# Abyssal Core（Core Deeper）バグ監査レポート＆修正案

- 対象コミット: `8b4a360`
- 監査範囲: クライアント（`src/`）、共有層（`shared/`）、オンラインサーバー（`server/`）

---

## 1. 最優先バグの原因と修正案（ご指摘の3点）

タイトル画面（`src/ui/TitleOverlay.tsx`）のデフォルトモードが **`'online'`（オンライン共有ワールド）** になっているため、通常起動時はオンラインモードで動作します。ご指摘の3点はすべて**オンラインモード側の実装漏れ・同期設計**が直接の原因です。

### [Critical-1] ツルハシの耐久力が減らない
- **該当箇所**: `src/engine/GameEngine.ts` (`performMiningAt`, `handleOnlineServerMessage`)
- **原因**:
  `performMiningAt()` 内で `if (this.playMode === 'online')` の分岐に入った際、サーバーへ `mine` メッセージを送信した直後に `return;` しており、その下にある `consumeSlotDurability(slot, 1)` が一切実行されていません。また、サーバーから `tile_delta` を受信した際も耐久力を減算していません。
- **修正案**:
  1. `tile_delta` 受信時（`isSelf && (msg.damaged || msg.destroyed)`）に選択中ツールの耐久力を減算する（または送信時に楽観的減算し、`resisted` 時に戻す）。
  2. 将来的なサーバー権威化のため、サーバー側の `players.inventory_json` にも耐久値を保持・同期する。

```ts
// src/engine/GameEngine.ts - handleOnlineServerMessage の case 'tile_delta': 内
if (isSelf && (msg.damaged || msg.destroyed)) {
  const slot = this.player.hotbar[this.player.selectedHotbarIndex];
  const item = slot ? getItemDef(slot.itemId) : undefined;
  const isTool = item?.category === 'tool' && typeof item.miningDamage === 'number';
  if (isTool && slot && (slot.durability === undefined || slot.durability > 0)) {
    consumeSlotDurability(slot, 1);
    if (slot.durability === 0) {
      this.showToast(`${item.name}が破損しました！（作業台で修理・補強可能）`);
    }
  }
}
```

---

### [Critical-2] 松明（およびブロック類）の数が減らない
- **該当箇所**: `src/engine/GameEngine.ts` (`performInteractOrPlaceAt`, `handleOnlineServerMessage`)
- **原因**:
  `performInteractOrPlaceAt()` のオンライン分岐で `this.netClient.send({ type: 'place', ... })` を返して即終了しており、`this.consumeSelectedHotbar(1)` が呼ばれていません。さらに `tile_delta` の `msg.placed` 受信時にも消費処理がないため、松明やブロックを無限に設置できてしまいます。
- **修正案**:
  1. サーバーから `tile_delta`（`placed: true` かつ `actorId === this.onlinePlayerId`）が返ったタイミングで、設置した `itemId` をホットバーから1個消費する（サーバーが設置を拒否した際にアイテムが消えない安全な方式）。
  2. 連打による二重消費・二重設置を防ぐため、`place` 送信時に短いクールダウン（例: 80ms）を設ける。

```ts
// src/engine/GameEngine.ts - handleOnlineServerMessage の case 'tile_delta': 内
} else if (msg.placed) {
  if (isSelf) {
    this.player.blocksPlaced += 1;
    this.consumeSelectedHotbar(1); // 設置確定時に1個消費
  }
  this.audio.playPlaceBlock(false, dx);
  this.renderer.spawnParticles(msg.tx + 0.5, 0.28, msg.ty + 0.5, '#fbbf24', 8, 1.8);
  this.emitHud(true);
}
```

---

### [Critical-3] 動きがカクつく（ぬるぬるにならない）
- **該当箇所**: `src/engine/GameEngine.ts` (`stepOnlinePlayerMovement`, `tick`), `src/renderer/SceneRenderer.ts` (`updateVisuals`), `src/net/PredictionBuffer.ts`
- **原因（4つの複合要因）**:
  1. **オンライン移動が実質 20fps 更新になっている（最大の原因）**
     ローカルモードの `stepPlayerMovement(dt)` は毎フレーム（60〜144Hz）で `player.x, player.y` を更新していますが、オンラインモードの `stepOnlinePlayerMovement(dt)` は `while (this.onlineInputAccum >= LOGIC_DT)` の中（**50ms = 20Hz刻み**）でしか `player.x, player.y` を更新していません。描画側の補間もないため、60Hz/120Hzモニターでもキャラとカメラが **20fpsでガクガク動いて見えます**。
  2. **オンライン移動に加速・減速スムージングがない**
     ローカルモードにある指数平滑化（`accelAlpha = 1 - Math.exp(-16 * dt)`）がなく、速度が `0` と `5.4` で瞬時に切り替わるため硬い動きになります。
  3. **サーバー補正（Reconciliation）による20Hzジッター**
     `PredictionBuffer.reconcile()` が `state_snapshot` 到着時（20Hz）に `blend = 0.35` で一気に座標を書き換えるため、わずかな遅延ズレがあるだけで20Hz周期でプルプル震えます。
  4. **1タイル移動ごとのライトマップ再計算スパイク**
     `LightingSystem` と `collectVisibleLights` がタイル境界をまたぐたびに41×41スキャン＋44×44レイキャストを実行するため、高密度な松明エリアでフレームタイムが跳ねます。

- **「ぬるぬる動作」のための修正案**:
  1. **論理座標（20Hz送信用）と描画座標（毎フレーム補間）を完全分離する**
     - `prevPlayerX, prevPlayerY` を保持し、描画時は `alpha = onlineInputAccum / LOGIC_DT` で線形補間（`lerp`）した座標を `SceneRenderer` に渡す。
     - または、クライアント移動自体は毎フレーム `dt` で滑らかに進め、20Hzごとに合算入力をサーバーへ送信する。
  2. **サーバー補正誤差（Error Offset）を毎フレーム指数減衰させる**
     - `reconcile` でズレが発生したら、いきなり座標を動かさず `visualErrorX += (authX - predX)` に加算し、毎フレーム `visualErrorX *= Math.exp(-18 * dt)` で0に収束させる。これで遅延があっても一切ガクつきません。
  3. **カメラ追従をフレームレート非依存の滑らかなダンピングに統一**
     - `SceneRenderer.ts` のカメラ追従ターゲットを、20Hzの論理座標ではなく**毎フレーム補間済みの描画座標**に向ける。
  4. **ライトマップ更新の軽量化**
     - `LightingSystem.ts` の `MOVE_THRESHOLD_SQ` を `0.25 * 0.25` 程度に調整し、移動中の再計算頻度を間引く（バイリニア補間が効いているため視覚劣化はほぼゼロ）。

```ts
// ぬるぬる化のイメージ（GameEngine.ts の描画座標計算）
// 1. 20Hzステップ直前に prevOnlineX = player.x; prevOnlineY = player.y; を保存
// 2. 描画フレーム側で線形補間 + サーバー補正誤差の指数減衰を適用
const onlineAlpha = Math.max(0, Math.min(1, this.onlineInputAccum / LOGIC_DT));
this.visualErrorX *= Math.exp(-18 * dt);
this.visualErrorY *= Math.exp(-18 * dt);
const renderX = this.prevOnlineX + (this.player.x - this.prevOnlineX) * onlineAlpha + this.visualErrorX;
const renderY = this.prevOnlineY + (this.player.y - this.prevOnlineY) * onlineAlpha + this.visualErrorY;
```

---

## 2. その他に発見されたバグ一覧（重要度順）

### High（ゲーム進行・体験を大きく損なうバグ）

| ID | 該当ファイル | バグ内容 | 修正案 |
| :--- | :--- | :--- | :--- |
| **H-1** | `server/WorldSimulation.ts`<br>`src/engine/GameEngine.ts` | **オンラインで壁を掘っても鉱石・ブロックが手に入らない**<br>`handleMine` が `result.drops` を破棄しており、クライアント側にもドロップ生成やインベントリ付与処理がない。 | `tile_delta` に `drops?: { itemId: string; count: number }[]` を含めて破壊者へ返し、クライアント側でドロップ生成または直接回収＋採掘XP付与を行う。 |
| **H-2** | `src/engine/GameEngine.ts`<br>`server/WorldSimulation.ts` | **オンラインで壁を削ってもHP表示が満タンのまま減らない**<br>クライアントの `wallDamage` マップが更新されないため、HUDのターゲットHPが常に `45/45` 等で固定される。 | `tile_delta` に `remainingHp` / `maxHp` を含め、クライアント側の `wallDamage` 表示キャッシュを更新する。 |
| **H-3** | `server/WorldSimulation.ts`<br>`server/storage/WorldRepository.ts` | **オンラインでインベントリ・装備・HPが保存されない**<br>`players` テーブルに `inventory_json` カラムがあるのに `'{}'` 固定で更新されない。リロードすると所持品が初期状態に戻る。 | インベントリ変更・採掘・設置時にサーバー側で所持品を更新し、`welcome` パケットで復元する。 |
| **H-4** | `server/WorldSimulation.ts` | **オンラインで設置方向（`dir`）が無視されている**<br>`handlePlace` 内に `void dir;` があり、コンベアやドリル等の向き情報が捨てられている。 | 設置物メタデータ（`containers` テーブル等）に `dir` を保存し、チャンク配信・`tile_delta` に含める。 |
| **H-5** | `server/WorldSimulation.ts` | **オンラインで「封印の大障壁」が永遠に壊せない**<br>`handleMine` で `applyMiningHit(..., false)` と `greatBarrierUnlocked` が `false` ハードコードされている。 | `world_meta` に `great_barrier_unlocked` を保存し、`WorldSimulation` から参照する。 |
| **H-6** | `src/engine/GameEngine.ts` | **オンラインモードで敵・戦闘・空腹・HP自然回復・ドロップ回収が完全停止している**<br>`tick()` 内の `stepSimulation(LOGIC_DT)` が `if (this.playMode === 'local')` で丸ごとスキップされている。 | ドロップ回収やローカル演出・バフタイマーなど共通処理を切り出し、敵AI・戦闘は段階的に `WorldSimulation` 側へ移植する。 |

### Medium（エッジケース・UX・整合性のバグ）

| ID | 該当ファイル | バグ内容 | 修正案 |
| :--- | :--- | :--- | :--- |
| **M-1** | `server/WorldSimulation.ts` | **オンライン設置時に所持アイテム検証がない（チート可能）**<br>クライアントが任意の `itemId` を `place` で送れば、未所持の作業台やチェストでも無限に設置できる。 | サーバー側インベントリ同期（H-3）と合わせて、設置前にサーバー側で所持数チェックと減算を行う。 |
| **M-2** | `src/engine/GameEngine.ts` | **オンラインでのダッシュ中にパケット遅延が起きると巻き戻る**<br>サーバーとクライアントで独立してダッシュ残り時間を減算しているため、1ティックでもズレると `PredictionBuffer` の予測座標と乖離する。 | `state_snapshot` にサーバー側の `dashActiveSec` を含めるか、クライアント予測誤差のスムーズ減衰（Critical-3）で吸収する。 |
| **M-3** | `src/ui/HudOverlay.tsx` | **耐久値0（破損）のツール・武器がUI上で分かりにくい**<br>耐久0になると素手扱いになるが、ホットバーの耐久バーが0%になるだけで赤枠や「破損」表示がない。 | `slot.durability === 0` のスロットに赤いオーバーレイまたは「破損」バッジを表示する。 |
| **M-4** | `src/engine/GameEngine.ts` | **オンラインでチェスト・作業台を置いても開けない／他プレイヤーと共有されない**<br>`performInteractOrPlaceAt` がオンライン時に `this.chests` へ登録せず、`containers` テーブルも未使用。 | サーバーの `containers` テーブルを使い、チェスト開閉・中身同期用のWSメッセージ（`chest_open`, `chest_update`）を追加する。 |

---

## 3. 推奨する修正の実施順序

一度に全部を直すと手戻りが大きくなるため、以下の3ステップで進めるのが最も安全です。

1. **Step 1（即効性・体感改善）**:
   - **Critical-1**（ツルハシ耐久減算）
   - **Critical-2**（松明・ブロック消費）
   - **Critical-3**（オンライン描画補間＋誤差スムージングによるぬるぬる化）
   - **H-1, H-2**（オンライン採掘ドロップ回収・壁HP表示）
2. **Step 2（オンラインの永続化）**:
   - **H-3, M-1**（`players.inventory_json` の保存・復元と設置時消費のサーバー検証）
   - **M-3**（破損ツールのUI警告表示）
3. **Step 3（マルチ機能拡張）**:
   - **M-4, H-4, H-5, H-6**（チェスト共有・設置方向・大障壁・敵AIのサーバー同期）