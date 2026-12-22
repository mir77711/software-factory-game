import test from "node:test";
import assert from "node:assert/strict";
import { fresh, applyAction, advance } from "./simulation.mjs";

for (const [tool, dockSteps, rule, expected] of [
  ["Reject", ["2", "2", "1", "2", "use", "0", "3", "0", "0"], "reject", 0],
  ["Switch", ["2", "2", "1", "use", "3", "0", "0"], "lift", true],
]) {
  test(`${tool} stays in hand until delivered to a belt`, () => {
    const game = fresh();
    game.random = () => 0.5;
    game.p.push(
      { id: 0, i: 39, dir: 2, xp: [0, 0, 0], timer: 0 },
      { id: 1, i: 43, dir: 0, xp: [0, 0, 0], timer: 0 },
    );
    const act = (player, action) => {
      assert.equal(applyAction(game, player, action), true);
      advance(game);
    };

    act(1, "use"); // Launch Loop at the kiosk.
    for (const step of dockSteps) act(0, step);
    const player = game.p[0];
    assert.equal(player.i, 39);
    assert.equal(player.load, tool);
    assert.equal(game.tiles[39].belt, undefined);

    act(0, "use"); // Accidental Space on bare floor.
    assert.equal(player.load, tool, `${tool} should remain in hand on bare floor`);
    assert.equal(game.tiles[39][rule], undefined, `${tool} should leave no hidden rule`);

    game.tiles[39].belt = 0; // A belt is later run across the same square.
    assert.equal(game.tiles[39][rule], undefined, `${tool} should not affect a later belt`);
    act(0, "use");
    assert.equal(player.load, undefined, `${tool} should be delivered to the belt`);
    assert.equal(game.tiles[39][rule], expected);
  });
}
