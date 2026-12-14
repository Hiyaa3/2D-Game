// sim-cli: runs the shared raid simulation for the server (see shared/README.md).
//   replay            reads { snapshot, seed, maxHealth, inputs } from stdin, writes the result JSON to stdout.
//   fixtures <dir>    runs every *.json fixture in <dir>; exit code 1 if any fails.

using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using RaidSim;

namespace SimCli
{
    public sealed class ReplayRequest
    {
        public Snapshot Snapshot;
        public uint Seed;
        public int MaxHealth;
        public InputEvent[] Inputs;
    }

    public sealed class FixtureExpect
    {
        public string Outcome;
        public string Reason;
        public int? RemainingHealth;
        public int? EndTick;
        public string Tier;
        public uint[] Checksums;
    }

    public sealed class Fixture
    {
        public string Name;
        public string Description;
        public Snapshot Snapshot;
        public uint Seed;
        public int MaxHealth;
        public InputEvent[] Inputs;
        public FixtureExpect Expect;
    }

    public static class Program
    {
        private static readonly JsonSerializerOptions ReadOptions = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            IncludeFields = true,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
        };

        public static int Main(string[] args)
        {
            if (args.Length >= 1 && args[0] == "replay") return RunReplay();
            if (args.Length >= 2 && args[0] == "fixtures") return RunFixtures(args[1]);
            Console.Error.WriteLine("usage: SimCli replay < request.json | SimCli fixtures <dir>");
            return 2;
        }

        // ---- replay ----

        private static int RunReplay()
        {
            ReplayResult result;
            try
            {
                string json = Console.In.ReadToEnd();
                ReplayRequest req = JsonSerializer.Deserialize<ReplayRequest>(json, ReadOptions);
                if (req == null) throw new ArgumentException("request is empty");
                if (req.Snapshot == null) throw new ArgumentException("snapshot is missing");
                result = Replay.Run(req.Snapshot, req.Seed, req.MaxHealth, req.Inputs ?? Array.Empty<InputEvent>());
            }
            catch (Exception e) when (e is JsonException || e is ArgumentException || e is NotSupportedException || e is InvalidOperationException)
            {
                Console.Error.WriteLine("bad input: " + OneLine(e.Message));
                return 2;
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("internal: " + e.GetType().Name + ": " + OneLine(e.Message));
                return 3;
            }

            Console.Out.Write(ResultJson(result));
            Console.Out.Write('\n');
            return 0;
        }

        private static string ResultJson(ReplayResult r)
        {
            using var stream = new MemoryStream();
            using (var w = new Utf8JsonWriter(stream))
            {
                w.WriteStartObject();
                w.WriteString("outcome", Lower(r.Outcome.ToString()));
                w.WriteString("reason", Lower(r.Reason.ToString()));
                w.WriteNumber("remainingHealth", r.RemainingHealth);
                w.WriteNumber("maxHealth", r.MaxHealth);
                w.WriteNumber("pct", r.Pct);
                w.WriteString("tier", Lower(r.Tier.ToString()));
                w.WriteNumber("endTick", r.EndTick);
                w.WriteStartArray("checksums");
                foreach (uint c in r.Checksums) w.WriteNumberValue(c);
                w.WriteEndArray();
                w.WriteEndObject();
            }
            return Encoding.UTF8.GetString(stream.ToArray());
        }

        // ---- fixtures ----

        private static int RunFixtures(string dir)
        {
            if (!Directory.Exists(dir))
            {
                Console.Error.WriteLine("fixtures directory not found: " + dir);
                return 2;
            }

            int failed = 0;
            try
            {
                if (!CheckSources(dir)) failed++;
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                Console.WriteLine("FAIL source guard: " + OneLine(e.Message));
                failed++;
            }

            string[] files = Directory.GetFiles(dir, "*.json");
            Array.Sort(files, StringComparer.Ordinal);
            if (files.Length == 0)
            {
                Console.Error.WriteLine("no fixtures in " + dir);
                return 1;
            }

            long accepted = 0, refused = 0;
            foreach (string file in files)
            {
                string label = Path.GetFileName(file);
                string error;
                try
                {
                    Fixture f = JsonSerializer.Deserialize<Fixture>(File.ReadAllText(file), ReadOptions);
                    error = CheckFixture(f);
                    if (error == null) error = CheckParryPrediction(f, ref accepted, ref refused);
                    if (f != null && !string.IsNullOrEmpty(f.Name)) label += " (" + f.Name + ")";
                }
                catch (Exception e) when (e is JsonException || e is ArgumentException || e is NotSupportedException
                    || e is InvalidOperationException || e is IOException || e is UnauthorizedAccessException)
                {
                    error = OneLine(e.Message);
                }

                if (error == null)
                {
                    Console.WriteLine("PASS " + label);
                }
                else
                {
                    Console.WriteLine("FAIL " + label + ": " + error);
                    failed++;
                }
            }

            Console.WriteLine("parry prediction self-check: " + (accepted + refused) + " ticks (" + accepted + " accepted, "
                + refused + " refused)");
            Console.WriteLine(failed == 0 ? "all fixtures passed" : failed + " failure(s)");
            return failed == 0 ? 0 : 1;
        }

        private static string CheckFixture(Fixture f)
        {
            if (f == null) return "empty fixture";
            if (f.Snapshot == null) return "snapshot is missing";
            if (f.Expect == null) return "expect is missing";
            InputEvent[] inputs = f.Inputs ?? Array.Empty<InputEvent>();

            ReplayResult a = Replay.Run(f.Snapshot, f.Seed, f.MaxHealth, inputs);
            ReplayResult b = Replay.Run(f.Snapshot, f.Seed, f.MaxHealth, inputs);
            if (ResultJson(a) != ResultJson(b)) return "not deterministic: two runs differ";

            var errors = new List<string>();
            FixtureExpect e = f.Expect;
            Compare(errors, "outcome", e.Outcome, Lower(a.Outcome.ToString()));
            Compare(errors, "reason", e.Reason, Lower(a.Reason.ToString()));
            Compare(errors, "tier", e.Tier, Lower(a.Tier.ToString()));
            Compare(errors, "remainingHealth", e.RemainingHealth?.ToString(), a.RemainingHealth.ToString());
            Compare(errors, "endTick", e.EndTick?.ToString(), a.EndTick.ToString());
            Compare(errors, "checksums", e.Checksums == null ? null : string.Join(",", e.Checksums), string.Join(",", a.Checksums));
            return errors.Count == 0 ? null : string.Join("; ", errors);
        }

        // Self-check of Raid.ParryWouldBeAccepted: for each tick t of the fixture's run (up to ParryCheckTicks), the
        // prediction before step t must equal "a parry press on step t entered Stance" (replayed from tick 0).
        private const int ParryCheckTicks = 1200;

        private static string CheckParryPrediction(Fixture f, ref long accepted, ref long refused)
        {
            InputEvent[] inputs = f.Inputs ?? Array.Empty<InputEvent>();
            var live = new Raid(f.Snapshot, f.Seed, f.MaxHealth);
            int next = 0;
            while (live.Outcome == Outcome.Running && live.Tick < ParryCheckTicks)
            {
                int t = live.Tick;
                bool predicted = live.ParryWouldBeAccepted;

                var probe = new Raid(f.Snapshot, f.Seed, f.MaxHealth);
                int pn = 0;
                while (probe.Tick < t)
                {
                    int a = Rules.ActionNone;
                    if (pn < inputs.Length && inputs[pn].Tick == probe.Tick) a = inputs[pn++].Action;
                    probe.Step(a);
                }
                probe.Step(Rules.ActionParry);
                bool entered = probe.Raider.Parry == ParryState.Stance && probe.Raider.ParryTicks == Rules.ParryStanceTicks;
                if (predicted != entered)
                    return "ParryWouldBeAccepted is " + predicted + " before tick " + t + " but a press there " + (entered ? "entered" : "did not enter") + " Stance";
                if (entered) accepted++; else refused++;

                int action = Rules.ActionNone;
                if (next < inputs.Length && inputs[next].Tick == t) action = inputs[next++].Action;
                live.Step(action);
            }
            return null;
        }

        private static void Compare(List<string> errors, string field, string expected, string actual)
        {
            if (expected == null) errors.Add("expect." + field + " is missing (actual " + actual + ")");
            else if (expected != actual) errors.Add(field + " expected " + expected + ", got " + actual);
        }

        // Guard: the simulation must not use non-integer numbers. Looks for ../RaidSim/Runtime next to the fixtures.
        // Flags the type names, Math/MathF/Mathf calls, and float literals (1.5, 2f, 3d, 4m, 1e5). Text after // is ignored.
        private static bool CheckSources(string fixturesDir)
        {
            string runtime = Path.GetFullPath(Path.Combine(fixturesDir, "..", "RaidSim", "Runtime"));
            if (!Directory.Exists(runtime))
            {
                Console.WriteLine("SKIP source guard: " + runtime + " not found");
                return true;
            }

            var banned = new Regex(@"\b(float|double|decimal|Single|Double|Decimal)\b|\b(Math|MathF|Mathf)\.|\b\d+\.\d+|\b\d+[fFdDmM]\b|\b\d+[eE][+-]?\d+\b");
            bool ok = true;
            string[] files = Directory.GetFiles(runtime, "*.cs", SearchOption.AllDirectories);
            Array.Sort(files, StringComparer.Ordinal);
            foreach (string file in files)
            {
                string[] lines = File.ReadAllLines(file);
                for (int i = 0; i < lines.Length; i++)
                {
                    string code = lines[i];
                    int comment = code.IndexOf("//", StringComparison.Ordinal);
                    if (comment >= 0) code = code.Substring(0, comment);
                    Match m = banned.Match(code);
                    if (!m.Success) continue;
                    Console.WriteLine("FAIL source guard: " + Path.GetFileName(file) + ":" + (i + 1) + " uses '" + m.Value
                        + "'. The simulation must use integers only (PHASE6.md 6.2).");
                    ok = false;
                }
            }
            if (ok) Console.WriteLine("PASS source guard (" + files.Length + " files, integers only)");
            return ok;
        }

        private static string Lower(string s)
        {
            return s.Length == 0 ? s : char.ToLowerInvariant(s[0]) + s.Substring(1);
        }

        private static string OneLine(string s)
        {
            return (s ?? "").Replace('\r', ' ').Replace('\n', ' ');
        }
    }
}
