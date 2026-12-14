using System;
using System.Collections.Generic;
using System.Linq;
using System.Numerics;
using System.Threading.Tasks;
using IdleGame.Api;
using UnityEngine;
using UnityEngine.UIElements;

namespace IdleGame
{
    // Renders server state. Never decides affordability or adds currency; see CLAUDE.md "Golden rule".
    // The Battle, Gear and Raids tabs live in GameManager.Battle.cs, GameManager.Gear.cs and GameManager.Raids.cs.
    [RequireComponent(typeof(UIDocument))]
    public partial class GameManager : MonoBehaviour
    {
        [SerializeField] string baseUrl = "http://localhost:3000";

        ApiClient api;
        GameState state;
        float syncedAt;
        bool busy;
        float nextRetryAt;
        const float RetrySeconds = 5f;

        VisualElement resourceBar;
        ScrollView upgradeList;
        Label pendingLabel, incomeLabel, storageLabel, toast;
        VisualElement gaugeFill;
        Button collectButton;
        readonly Dictionary<string, Label> resourceLabels = new();
        IVisualElementScheduledItem toastHide;
        VisualElement root;
        static readonly string[] Tabs = { "mine", "battle", "gear", "raids" };

        void Awake()
        {
            api = new ApiClient(baseUrl);
            root = GetComponent<UIDocument>().rootVisualElement;
            foreach (var tab in Tabs) root.Q<Button>("tab-" + tab).clicked += () => ShowTab(tab);
            InitBattle();
            InitGear();
            InitRaids();
            resourceBar = root.Q("resource-bar");
            upgradeList = root.Q<ScrollView>("upgrades");
            pendingLabel = root.Q<Label>("pending");
            incomeLabel = root.Q<Label>("income");
            storageLabel = root.Q<Label>("storage");
            gaugeFill = root.Q("gauge-fill");
            toast = root.Q<Label>("toast");
            collectButton = root.Q<Button>("collect");
            collectButton.clicked += () => _ = Run(async () =>
            {
                var res = await api.Collect();
                Apply(res.state);
                ShowToast("+" + Format(Amount.Of(res.earned.amounts, "gold")) + " gold", true);
            });
        }

        void Start() => Resync();

        void OnApplicationPause(bool paused)
        {
            if (!paused) Resync();
        }

        void OnApplicationFocus(bool focused)
        {
            if (focused) Resync();
        }

        // Loads state from the server. If nothing has loaded yet (e.g. the server was down
        // at startup), logs in first; Update() keeps retrying until it succeeds.
        void Resync()
        {
            if (raiding) return; // the raid scene owns the screen; OnRaidDone re-syncs once
            nextRetryAt = Time.realtimeSinceStartup + RetrySeconds;
            _ = Run(async () =>
            {
                if (state == null) await api.Login();
                Apply(await api.GetState());
            });
        }

        void Update()
        {
            if (raiding) return;
            if (state == null)
            {
                if (!busy && Time.realtimeSinceStartup >= nextRetryAt) Resync();
                return;
            }
            UpdateBattle();
            UpdateRaids();
            // Display only: count pending up from the server's figure, stopping at the offline cap.
            var extra = Math.Max(0, Math.Min((long)(Time.realtimeSinceStartup - syncedAt), state.offlineCapSeconds - state.pending.seconds));
            var gold = Amount.Of(state.pending.amounts, "gold") + Amount.Of(state.incomePerSecond, "gold") * extra;
            pendingLabel.text = Format(gold) + " gold";

            var stored = state.pending.seconds + extra;
            var full = stored >= state.offlineCapSeconds;
            gaugeFill.style.width = Length.Percent(state.offlineCapSeconds > 0 ? 100f * stored / state.offlineCapSeconds : 100f);
            storageLabel.text = full ? "Storage full" : $"{Duration(stored)} of {Duration(state.offlineCapSeconds)}";
        }

        // Replaces local state with what the server returned and redraws.
        void Apply(GameState s)
        {
            var previous = state;
            state = s;
            syncedAt = Time.realtimeSinceStartup;
            RenderBattle(s);
            RenderGear(s);
            RenderRaids(s);
            if (previous != null && s.combat.stage > previous.combat.stage) ShowClearedToast(previous, s);

            foreach (var (key, amount) in s.resources)
            {
                if (!resourceLabels.TryGetValue(key, out var label))
                {
                    var chip = new VisualElement();
                    chip.AddToClassList("resource");
                    chip.AddToClassList("res-" + key);
                    var icon = new VisualElement();
                    icon.AddToClassList("resource-icon");
                    chip.Add(icon);
                    label = new Label();
                    label.AddToClassList("resource-amount");
                    chip.Add(label);
                    resourceBar.Add(chip);
                    resourceLabels[key] = label;
                }
                label.text = Format(BigInteger.Parse(amount));
            }

            incomeLabel.text = $"+{Format(Amount.Of(s.incomePerSecond, "gold"))} gold/sec";

            upgradeList.Clear();
            foreach (var u in s.upgrades)
            {
                var card = new VisualElement();
                card.AddToClassList("card");
                card.AddToClassList("upgrade-row");

                var icon = new VisualElement();
                icon.AddToClassList("upgrade-icon");
                icon.AddToClassList("icon-" + u.key);
                card.Add(icon);

                var text = new VisualElement();
                text.AddToClassList("upgrade-text");
                var title = Styled(new VisualElement(), "upgrade-title");
                title.Add(Styled(new Label(u.name), "upgrade-name"));
                var levelText = u.maxLevel.HasValue ? $"Lv {u.level} of {u.maxLevel}" : $"Lv {u.level}";
                title.Add(Styled(new Label(levelText), "upgrade-level", "muted"));
                text.Add(title);
                text.Add(Styled(new Label(u.description), "upgrade-desc", "secondary"));
                card.Add(text);

                var key = u.key;
                var buy = new Button(() => _ = Run(async () => Apply((await api.Buy(key)).state)))
                {
                    text = u.nextCost == null ? "Maxed" : $"{Format(BigInteger.Parse(u.nextCost.amount))} {u.nextCost.resource}",
                };
                buy.SetEnabled(u.canAfford);
                Styled(buy, "btn", "upgrade-buy");
                card.Add(buy);

                upgradeList.Add(card);
            }
        }

        // Runs one server call at a time and shows any error as a toast.
        async Task Run(Func<Task> action)
        {
            if (busy) return;
            busy = true;
            collectButton.SetEnabled(false);
            try
            {
                await action();
            }
            catch (ApiException e)
            {
                ShowToast(e.Message, false);
                Debug.LogWarning($"API {e.Status} {e.Code}: {e.Message}");
            }
            catch (Exception e)
            {
                // Anything unexpected (bad JSON, a bug in Apply, ...) must not vanish silently.
                ShowToast("Something went wrong", false);
                Debug.LogException(e);
            }
            finally
            {
                busy = false;
                collectButton.SetEnabled(true);
            }
        }

        void ShowTab(string name)
        {
            foreach (var tab in Tabs)
            {
                root.Q("panel-" + tab).EnableInClassList("hidden", tab != name);
                root.Q("tab-" + tab).EnableInClassList("active", tab == name);
            }
        }

        // Stages also clear on their own between syncs, so say what changed.
        void ShowClearedToast(GameState before, GameState after)
        {
            int from = before.combat.stage + 1, to = after.combat.stage;
            var text = from == to ? $"Stage {to} cleared" : $"Stages {from}–{to} cleared";
            var known = new HashSet<string>(before.items.Select(i => i.id));
            var found = after.items.Where(i => !known.Contains(i.id)).Select(i => $"{i.rarityName} {i.name}").ToList();
            if (found.Count > 0) text += " · found " + string.Join(", ", found);
            ShowToast(text, true);
        }

        void ShowToast(string message, bool ok)
        {
            toast.text = message;
            toast.EnableInClassList("ok", ok);
            toast.RemoveFromClassList("hidden");
            toastHide?.Pause();
            toastHide = toast.schedule.Execute(() => toast.AddToClassList("hidden")).StartingIn(2500);
        }

        static T Styled<T>(T e, params string[] classes) where T : VisualElement
        {
            foreach (var c in classes) e.AddToClassList(c);
            return e;
        }

        static string Format(BigInteger n) => n.ToString("N0");
        static string Format(double n) => Math.Floor(n).ToString("N0");

        static string Duration(long seconds)
        {
            var t = TimeSpan.FromSeconds(seconds);
            if (t.TotalHours >= 1) return t.Minutes == 0 ? $"{(int)t.TotalHours} h" : $"{(int)t.TotalHours} h {t.Minutes} m";
            if (t.TotalMinutes >= 1) return $"{t.Minutes} m";
            return $"{t.Seconds} s";
        }
    }
}
