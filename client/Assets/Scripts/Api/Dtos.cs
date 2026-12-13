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
