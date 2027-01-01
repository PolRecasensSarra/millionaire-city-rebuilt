import crypto from "crypto";
import { buildCommandEnvelope, buildLoginEnvelope, DEFAULT_SYNC, normalizeIncomingCommandList } from "@mcity/shared";
import type { PacketCommand } from "@mcity/shared";
import type { JsonObject } from "@mcity/shared/dist/types.js";
import type { CommandService } from "./commandHandlers.js";
import type { SaveRepository } from "./repository.js";
import type { GoldPackageReward } from "./rules.js";

export interface GameRequestContext {
  repository: SaveRepository;
  commands: Pick<CommandService, "handleCommand">;
  goldPackageRewards: Map<string, GoldPackageReward>;
  cashToCoins: number;
}

/** Handles one POST to /Game and returns the XML envelope the Flash client expects. */
export function handleGameRequest(context: GameRequestContext, body: Record<string, unknown>): string {
  const { repository, commands, goldPackageRewards, cashToCoins } = context;
  const user = repository.ensureDefaultUser();
  const uid = String(body.uid ?? "");
  const cmd = String(body.cmd ?? "");

  if (uid !== user.ext_id && uid !== String(user.id)) {
    console.warn(`[game] Ignoring uid mismatch for private server session: received=${uid} expected=${user.ext_id}/${user.id}`);
  }

  if (cmd === "login") {
    const token = crypto.randomBytes(16).toString("hex");
    repository.setSession(user.id, token, DEFAULT_SYNC);
    console.log("[game] login accepted");
    return buildLoginEnvelope({
      _cmd: "logOK",
      _dat: repository.getLoginResponse(user.id),
      _sync: DEFAULT_SYNC
    });
}

if (cmd === "payments") {
  const paymentData = safeJsonParse<JsonObject>(String(body.data ?? "{}"), {});
  const awardedGold = applyOfflinePayment(repository, user.id, paymentData, goldPackageRewards, cashToCoins);
  const sync = awardedGold > 0
    ? repository.incrementSessionSync(user.id)
    : repository.getSession(user.id)?.sync ?? DEFAULT_SYNC;
  return buildCommandEnvelope(
      [
        {
          _cmd: "payments",
          _dat: {
            success: "1",
            unavailableOffline: "1",
            privateServerFreePurchase: "1",
            awardedGold: String(awardedGold)
          }
        }
      ],
      -1,
      sync
    );
  }

  if (!isSignatureValid(body, repository.getSession(user.id)?.token ?? "")) {
    console.warn(`[game] Ignoring signature mismatch for cmd=${cmd}.`);
  }

  if (cmd !== "cmdList") {
    return buildCommandEnvelope(
      [
        {
          _cmd: cmd || "noop",
          _dat: { success: "true", ignored: "1", unsupportedRoot: "1" }
        }
      ],
      -1,
      repository.getSession(user.id)?.sync ?? DEFAULT_SYNC
    );
  }

  const payload = safeJsonParse<JsonObject>(String(body.data ?? "{}"), {});
  const packetCommands = normalizeIncomingCommandList(payload);
  console.log(`[game] cmdList ${packetCommands.map((entry) => entry._cmd).join(", ")}`);
  let msgCount = typeof payload._msgCount === "number" ? payload._msgCount : Number(payload._msgCount ?? -1);

  if (!Number.isFinite(msgCount)) {
    console.warn(`[game] Invalid message count for cmdList, defaulting to -1: ${String(payload._msgCount ?? "")}`);
    msgCount = -1;
  }

  const responses = packetCommands.flatMap((entry) => {
    try {
      return commands.handleCommand(user.id, entry);
    } catch (error) {
      console.warn(`[game] Command handler failed for ${entry._cmd}:`, error);
      return [
        {
          _cmd: entry._cmd,
          _dat: {
            success: "false",
            ignored: "1",
            offlineError: "1"
          },
          _sync: repository.getSession(user.id)?.sync ?? DEFAULT_SYNC
        } satisfies PacketCommand
      ];
    }
  });

  return buildCommandEnvelope(responses, msgCount, repository.getSession(user.id)?.sync ?? DEFAULT_SYNC);
}

function isSignatureValid(rawBody: Record<string, unknown>, sessionToken: string): boolean {
  if (!sessionToken) {
    return true;
  }

  const provided = String(rawBody.sig ?? "");
  if (!provided) {
    return false;
  }

  const params = Object.entries(rawBody)
    .filter(([key]) => key !== "sig")
    .map(([key, value]) => ({ key, value: String(value ?? "") }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { sensitivity: "base" }));

  const serialized = params.map(({ key, value }) => `${key}=${value}`).join("&");
  const expected = crypto.createHash("md5").update(`${serialized}${sessionToken}Host4h`).digest("hex");
  return expected === provided || provided === "pass";
}

function applyOfflinePayment(
  repository: SaveRepository,
  userId: number,
  payload: JsonObject,
  goldPackageRewards: Map<string, GoldPackageReward>,
  cashToCoins: number
): number {
  if (String(payload.type ?? "").trim().toLowerCase() !== "gold") {
    return 0;
  }

  const sku = String(payload.sku ?? "").trim();
  const reward = goldPackageRewards.get(sku);
  if (!reward) {
    return 0;
  }

  const awardedGold = reward.gold + reward.freeGold;
  if (awardedGold <= 0) {
    return 0;
  }

  const universe = repository.getDocument<JsonObject>(userId, "universe");
  const root = universe.universe;
  if (!Array.isArray(root)) {
    return 0;
  }

  const profile = root.find(
    (entry): entry is JsonObject =>
      Boolean(entry && typeof entry === "object" && Array.isArray((entry as { Profile?: unknown }).Profile))
  );
  if (!profile) {
    return 0;
  }

  const currentGold = Number(profile.DCCash ?? "0");
  const currentPaidGold = Number(profile.DCCashPaid ?? "0");
  const currentCompanyValue = Number(profile.companyValue ?? "0");
  profile.DCCash = String((Number.isFinite(currentGold) ? currentGold : 0) + awardedGold);
  profile.DCCashPaid = String((Number.isFinite(currentPaidGold) ? currentPaidGold : 0) + reward.gold);
  profile.companyValue = String((Number.isFinite(currentCompanyValue) ? currentCompanyValue : 0) + awardedGold * cashToCoins);

  repository.setDocument(userId, "universe", universe);
  return awardedGold;
}

function safeJsonParse<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
