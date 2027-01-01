import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CommandService } from "../../server/src/commandHandlers.js";
import { MCityDatabase } from "../../server/src/database.js";
import { handleGameRequest } from "../../server/src/gameRequest.js";
import { SaveRepository } from "../../server/src/repository.js";
import { PacketSaveRepository } from "../src/packetRepository";

type Command = { _cmd: string; _dat: Record<string, unknown> };

const cleanups: Array<() => void> = [];
const reward = { goldPackageRewards: new Map(), cashToCoins: 60000 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanups.splice(0).forEach((cleanup) => cleanup());
});

/** The same save behind the stock repository and behind the cached one. */
function createPair() {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcity-packet-"));
  const stockPath = path.join(root, "stock.sqlite");
  const cachedPath = path.join(root, "cached.sqlite");
  // MCITY_TEST_SAVE runs the comparison on a copy of a real city.
  const seedPath = process.env.MCITY_TEST_SAVE;
  if (seedPath) {
    for (const target of [stockPath, cachedPath]) {
      for (const suffix of ["", "-wal"]) {
        if (fs.existsSync(seedPath + suffix)) fs.copyFileSync(seedPath + suffix, target + suffix);
      }
    }
  }
  const stockDb = new MCityDatabase(stockPath);
  const cachedDb = new MCityDatabase(cachedPath);
  const stock = new SaveRepository(stockDb);
  const cached = new PacketSaveRepository(cachedDb);
  for (const repository of [stock, cached]) {
    repository.ensureDefaultUser();
    repository.setSession(1, "token", 1);
    // A finished tutorial, so the save checks do not replace the starter city.
    const universe = repository.getDocument<any>(1, "universe");
    universe.universe.find((entry: any) => entry.Profile).tutorialEnd = "1";
    repository.setDocument(1, "universe", universe);
  }
  cached.flush();
  cached.recheckSave();
  cached.flush();
  stock.ensureDefaultUser();
  cleanups.push(() => {
    stockDb.close();
    cachedDb.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const stockCommands = new CommandService(stock);
  const cachedCommands = new CommandService(cached);
  const documents = (database: MCityDatabase) =>
    database.db.prepare("SELECT user_id, tag, json FROM save_documents ORDER BY user_id, tag").all();
  const sync = (database: MCityDatabase) => database.db.prepare("SELECT token, sync FROM sessions").all();

  return {
    cached,
    cachedDb,
    cachedCommands,
    cityItems: () =>
      stock
        .getDocument<any>(1, "universe")
        .universe.find((entry: any) => entry.World)
        .World.find((entry: any) => entry.Company).Company as Array<{ sid: string; sku: string }>,
    send(list: Command[]) {
      const body = { uid: "1", cmd: "cmdList", sig: "pass", data: JSON.stringify({ _msgCount: 1, _cmdList: list }) };
      const expected = handleGameRequest({ repository: stock, commands: stockCommands, ...reward }, body);
      const actual = cached.runPacket(cachedCommands, (commands) =>
        handleGameRequest({ repository: cached, commands, ...reward }, body)
      );
      expect(actual).toBe(expected);
      expect(documents(cachedDb)).toEqual(documents(stockDb));
      expect(sync(cachedDb)).toEqual(sync(stockDb));
    }
  };
}

function createRandom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const int = (max: number) => Math.floor(next() * max);
  return { next, int, pick: <T>(items: readonly T[]): T => items[int(items.length)] };
}

function randomCommand(random: ReturnType<typeof createRandom>, sids: string[]): Command {
  const security = random.next() < 0.6
    ? { DCCoins: random.int(9e7), DCCash: random.int(500), exp: random.int(1e7), companyValue: random.int(1e9), coins: random.int(900) - 400 }
    : undefined;
  const sid = random.next() < 0.8 ? random.pick(sids) : String(90_000 + random.int(50));
  const sku = random.pick(["houses_001_001", "houses_006_002", "houses_012_001", "commerce_coffee", "decorations_tree_01"]);
  const position = { x: String(random.int(60) - 30), y: String(random.int(60) - 30) };
  const state = { id: random.pick(["0", "1", "5"]), mode: random.pick(["0", "1", "5", "14", "15"]), time: String(random.int(9e7)), contractSku: random.pick(["151", "133", "106"]) };
  const builders: Array<() => Command> = [
    () => ({ _cmd: "update_item", _dat: { action: "new_item", sid, sku, whose: "0", ...position, security } }),
    () => ({ _cmd: "update_item", _dat: { action: "new_state", sid, ...state, security } }),
    () => ({ _cmd: "update_item", _dat: { action: "new_state", sid, item: { sku, sid, csid: "1", ...position, Item: [{ State: [], ...state }] }, security } }),
    () => ({ _cmd: "update_item", _dat: { action: "move", sid, ...position, security } }),
    () => ({ _cmd: "update_item", _dat: { action: "sell", sid, security } }),
    () => ({ _cmd: "update_map", _dat: { action: random.pick(["add", "del"]), type: random.pick(["road", "terrain", "sea"]), ...position, security } }),
    () => ({ _cmd: "update_plots", _dat: { action: random.pick(["bought", "other"]), index: random.int(40) - 2, security } }),
    () => ({ _cmd: "update_missions", _dat: { sku: random.next() < 0.9 ? String(random.int(90)) : "", security } }),
    () => ({ _cmd: "update_missions", _dat: { xml: { Missions: [{ Up: [], chunk: "1,2" }, { Reached: [], chunk: "3" }] } } }),
    () => ({ _cmd: "update_pollmanager", _dat: { action: random.pick(["add", "set"]), type: random.pick(["earn", "build", ""]), parameter: random.pick(["/1", ""]), value: random.pick([3, 9, "x"]) } }),
    () => ({ _cmd: "update_profile", _dat: { action: random.pick(["ranking", "boss_genre", "city_name_codes", "tutorial_completed", "fourMillions", "checkmail", "planeSku"]), value: random.pick(["1", "65,66,67", "plane_04"]) } }),
    () => ({ _cmd: "update_profile", _dat: { action: "gameConfig", music: "1", sound: random.pick(["0", "1"]) } }),
    () => ({ _cmd: "update_money", _dat: { action: random.pick(["first_visit", "buy"]), coins: random.int(1e7), security } }),
    () => ({ _cmd: "update_collectible", _dat: { action: random.pick(["KEEP", "BUY", "SELL", "GET_REWARD", "SEND"]), sku: `gift_0${10 + random.int(50)}`, sid, security } }),
    () => ({ _cmd: "add_upgrade_item", _dat: { sid, targetUserId: random.pick([1, 100, 101]), userId: 1 } }),
    () => ({ _cmd: "update_daily_reward", _dat: { dailyRewardsCount: random.int(5), dailyRewardsLastGivenDate: 1 } }),
    () => ({ _cmd: "get_world", _dat: { targetUserId: random.pick([1, 100, 101]) } }),
    () => ({ _cmd: random.pick(["get_upgrades_list", "get_collectibles_list", "get_game_config", "update_next_rent", "ping"]), _dat: {} }),
    () => ({ _cmd: random.pick(["update_money", "update_item", "update_map"]), _dat: null as never })
  ];
  return random.pick(builders)();
}

describe("PacketSaveRepository", () => {
  test.each([1, 2, 3, 4])("answers and stores the same as the stock repository (seed %i)", (seed) => {
    vi.useFakeTimers({ now: 1_790_000_000_000, toFake: ["Date"] });
    const pair = createPair();
    const random = createRandom(seed);
    for (let packet = 0; packet < 120; packet += 1) {
      vi.advanceTimersByTime(random.int(600_000));
      const sids = pair.cityItems().map((item) => item.sid);
      pair.send(Array.from({ length: 1 + random.int(12) }, () => randomCommand(random, sids)));
    }
  }, 60_000);

  test("writes the city once per packet", () => {
    vi.useFakeTimers({ now: 1_790_000_000_000, toFake: ["Date"] });
    const pair = createPair();
    const transaction = vi.spyOn(pair.cachedDb.db, "transaction");
    const prepare = vi.spyOn(pair.cachedDb.db, "prepare");
    pair.send(Array.from({ length: 11 }, () => ({ _cmd: "update_profile", _dat: { action: "ranking", value: "7" } })));
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls.filter(([sql]) => sql.startsWith("INSERT OR REPLACE INTO save_documents"))).toHaveLength(1);
  });

  test("rollback drops everything that was not flushed", () => {
    const { cached } = createPair();
    const before = cached.getDocument(1, "universe");
    cached.setDocument(1, "universe", { universe: [] });
    cached.setSession(1, "other", 99);
    cached.rollback();
    expect(cached.getDocument(1, "universe")).toEqual(before);
    expect(cached.getSession(1)?.token).toBe("token");
  });
});
