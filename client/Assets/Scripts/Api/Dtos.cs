using System;
using System.Collections.Generic;
using System.Numerics;

// Shapes match the server JSON (see CLAUDE.md). Amounts stay strings; parse with Amount.Of.
namespace IdleGame.Api
{
    public static class Amount
    {
        public static BigInteger Of(Dictionary<string, string> amounts, string key) =>
            amounts != null && amounts.TryGetValue(key, out var s) ? BigInteger.Parse(s) : BigInteger.Zero;
    }

    public class Player
    {
        public string id;
        public string displayName;
        public DateTime createdAt;
        public Dictionary<string, string> resources;
    }

    public class AuthResponse
    {
        public string token;
        public bool created;
        public Player player;
    }

    public class Earned
    {
        public long seconds;
        public bool capped;
        public Dictionary<string, string> amounts;
    }

    public class Cost
    {
        public string resource;
        public string amount;
    }

    public class Upgrade
    {
        public string key;
        public string name;
        public string description;
        public int level;
        public int? maxLevel;
        public Cost nextCost;
        public bool canAfford;
    }

    public class GameState
    {
        public DateTime serverTime;
        public DateTime lastCollectedAt;
        public Dictionary<string, string> resources;
        public Dictionary<string, string> incomePerSecond;
        public long offlineCapSeconds;
        public Earned pending;
        public List<Upgrade> upgrades;
        public Stats hero;
        public Combat combat;
        public List<Slot> slots;
        public List<Item> items;
        public RaidsInfo raids;
    }

    // ---- Raids (PHASE6.md slice 6.1) ----

    public class RaidsInfo
    {
        public int maxTorches;
        public long torchRegenSeconds;
        public DateTime? nextTorchAt;
        public string activeRaidId;
        /// The next tutorial raid (slice 6.2); null once all of them are cleared.
        public RaidTutorial tutorial;
    }

    public class RaidTutorial
    {
        public int step;
        public int total;
    }

    public class RaidStakes
    {
        public string gold;
        public string glimmerite;
    }

    public class StartedRaid
    {
        public string id;
        public string kind;
        /// The contract snapshot (shared/README.md); Newtonsoft maps it straight onto RaidSim's public fields.
        public RaidSim.Snapshot snapshot;
        public uint seed;
        public int maxHealth;
        public DateTime expiresAt;
        public RaidStakes stakes;
        /// Set when this raid is a tutorial (slice 6.2). Never shown to the player.
        public RaidTutorial tutorial;
        /// Whose shaft is being raided; may be missing from older servers.
        public RaidDefender defender;
    }

    public class RaidDefender
    {
        public string name;
        public int defenseLevel;
    }

    public class RaidStartResponse
    {
        public StartedRaid raid;
        public GameState state;
    }

    public class RaidInputEvent
    {
        public int tick;
        public int action;
    }

    public class RaidFinishBody
    {
        public List<RaidInputEvent> inputs;
        public List<uint> checksums;
    }

    public class RaidResult
    {
        /// "cleared" or "failed"
        public string outcome;
        /// "exit", "health", "time", or a server failure: "expired" (remainingHealth and endTick null), "late" or "rejected" (remainingHealth null)
        public string reason;
        /// "full", "clear", "scraped" or "failed"
        public string tier;
        public int pct;
        public int? remainingHealth;
        public int maxHealth;
        public int? endTick;
        public RaidStakes rewards;
        public int? checksumMismatchTick;
        public RaidDefender defender;
    }

    public class RaidFinishResponse
    {
        public RaidResult result;
        public GameState state;
    }

    // Hero and enemy stats are plain numbers (they can outgrow int, so double).
    public class Stats
    {
        public double attack;
        public double health;
    }

    public class Enemy : Stats
    {
        public string name;
    }

    public class Combat
    {
        public int stage;
        public int nextStage;
        /// "advancing", "boss" or "stuck"
        public string status;
        public int bossEvery;
        public int secondsPerStage;
        public DateTime? nextClearAt;
        public List<Enemy> enemies;
    }

    public class Slot
    {
        public string key;
        public string name;
        public string type;
        public string itemId;
    }

    public class Item
    {
        public string id;
        public string key;
        public string name;
        public string type;
        public string typeName;
        public string rarity;
        public string rarityName;
        public string stat;
        public string statName;
        public double value;
        public int level;
        public int maxLevel;
        public string slot;
        public Cost upgradeCost;
        public bool canAfford;
        public Cost sellValue;
    }

    public class Attack
    {
        public int wave;
        /// "hero" or "enemy"
        public string by;
        public double damage;
        public double heroHealth;
        public double enemyHealth;
    }

    public class Fight
    {
        public int stage;
        public bool won;
        public Stats hero;
        public List<Enemy> enemies;
        public List<Attack> attacks;
    }

    public class Rewards
    {
        public string gold;
        public Item item;
    }

    public class FightResponse
    {
        public Fight fight;
        public Rewards rewards;
        public GameState state;
    }

    public class StateResponse
    {
        public GameState state;
    }

    public class CollectResponse
    {
        public Earned earned;
        public GameState state;
    }

    public class BoughtUpgrade
    {
        public string key;
        public int level;
        public string paid;
    }

    public class BuyResponse
    {
        public BoughtUpgrade upgrade;
        public GameState state;
    }

    public class ErrorBody
    {
        public string code;
        public string message;
    }

    public class ErrorEnvelope
    {
        public ErrorBody error;
    }
}
