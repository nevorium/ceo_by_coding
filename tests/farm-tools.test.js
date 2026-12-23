/**
 * Regresi: tanpa alat di tangan, lahan tidak boleh dibajak / disiram.
 * Memanggil method GameScene & Hotbar yang asli; hanya Phaser dan EditorBridge
 * (Monaco) yang di-stub supaya bisa di-import di Node.
 */
import './setup-env.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

const hooks = `
const STUBS = {
  'stub:phaser': 'export default { Scene: class {}, GameObjects: { Sprite: class {} } };',
  'stub:editor': 'export class EditorBridge {}',
};
export async function resolve(specifier, context, next) {
  if (specifier === 'phaser') return { url: 'stub:phaser', shortCircuit: true };
  if (specifier.endsWith('/ui/EditorBridge.js')) return { url: 'stub:editor', shortCircuit: true };
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (STUBS[url]) return { format: 'module', source: STUBS[url], shortCircuit: true };
  return next(url, context);
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const { GameScene } = await import('../src/scenes/GameScene.js');
const { default: Hotbar } = await import('../src/ui/Hotbar.js');
const { default: GridManager } = await import('../src/systems/GridManager.js');
const { GRID_COLS, GRID_ROWS } = await import('../src/config/constants.js');

const X = 5;
const Y = 8;

/** Scene minimal dengan satu item di slot hotbar aktif (null = tangan kosong). */
function createScene(heldItem) {
  const messages = [];
  const hotbar = Object.assign(Object.create(Hotbar.prototype), {
    slots: [heldItem],
    slotQuantities: [heldItem ? 5 : 0],
    activeSlot: 0,
    _renderSlot: () => {},
  });
  const scene = Object.assign(Object.create(GameScene.prototype), {
    gridManager: new GridManager(GRID_COLS, GRID_ROWS),
    hotbar,
    hud: { showMessage: (text) => messages.push(text) },
    marketUI: { isVisible: () => false, show: () => {} },
    marketZone: { x: 0, y: 0, w: 0, h: 0 },
    player: { tileX: X, tileY: Y - 1 },
    cursorTileX: X,
    cursorTileY: Y,
    _updateTileSprite: () => {},
    _updatePlantSprite: () => {},
    _emitDirtParticles: () => {},
    _emitWaterParticles: () => {},
  });
  const tile = scene.gridManager.getTile(X, Y);
  return { scene, tile, messages };
}

/** Dua jalur input: klik / SPACE (cursor) dan tombol E (smart action). */
const INPUTS = {
  'klik/SPACE': ({ scene }) => scene._useHotbarItem(),
  'tombol E': ({ scene, tile }) => scene._doSmartAction(X, Y, tile),
};

const NOT_FARM_TOOLS = [null, 'crafting_table_kit', 'stone'];

for (const [inputName, act] of Object.entries(INPUTS)) {
  test(`${inputName}: tangan kosong / bukan alat tidak membajak rumput`, () => {
    for (const held of NOT_FARM_TOOLS) {
      const ctx = createScene(held);
      act(ctx);
      assert.equal(ctx.tile.isTilled, false, `item: ${held}`);
      assert.equal(ctx.tile.isWatered, false, `item: ${held}`);
    }
  });

  test(`${inputName}: tangan kosong / bukan alat tidak menyiram tanah bajakan`, () => {
    for (const held of NOT_FARM_TOOLS) {
      const ctx = createScene(held);
      ctx.scene.gridManager.tillTile(X, Y);
      act(ctx);
      act(ctx);
      assert.equal(ctx.tile.isWatered, false, `item: ${held}`);
    }
  });

  test(`${inputName}: Cangkul hanya membajak, Penyiram hanya menyiram`, () => {
    const plow = createScene('plow');
    act(plow);
    assert.equal(plow.tile.isTilled, true);
    act(plow);
    assert.equal(plow.tile.isWatered, false, 'Cangkul tidak boleh menyiram');

    const can = createScene('watering_can');
    act(can);
    assert.equal(can.tile.isTilled, false, 'Penyiram tidak boleh membajak');
    can.scene.gridManager.tillTile(X, Y);
    act(can);
    assert.equal(can.tile.isWatered, true);
  });
}

test('tombol E dengan alat lain di tangan juga tidak mengubah lahan', () => {
  for (const held of ['pickaxe', 'wheat_seed']) {
    const ctx = createScene(held);
    ctx.scene._doSmartAction(X, Y, ctx.tile);
    assert.equal(ctx.tile.isTilled, false, `item: ${held}`);
    ctx.scene.gridManager.tillTile(X, Y);
    ctx.scene._doSmartAction(X, Y, ctx.tile);
    assert.equal(ctx.tile.isWatered, false, `item: ${held}`);
  }
});

test('pemain diberi tahu alat apa yang harus dipegang', () => {
  const ctx = createScene(null);
  ctx.scene._doSmartAction(X, Y, ctx.tile);
  ctx.scene.gridManager.tillTile(X, Y);
  ctx.scene._doSmartAction(X, Y, ctx.tile);
  assert.match(ctx.messages[0], /Cangkul/);
  assert.match(ctx.messages[1], /Penyiram/);
});

test('menanam benih di tanah basah tetap jalan lewat tombol E', () => {
  const ctx = createScene('wheat_seed');
  ctx.scene.gridManager.tillTile(X, Y);
  ctx.scene.gridManager.waterTile(X, Y);
  ctx.scene._doSmartAction(X, Y, ctx.tile);
  assert.equal(ctx.tile.hasPlant, true);
  assert.equal(ctx.tile.plantType, 'wheat');
});
