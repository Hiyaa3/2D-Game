using System;
using System.Numerics;
using IdleGame.Api;
using UnityEngine;
using UnityEngine.UIElements;

namespace IdleGame.Raids
{
    // Health bar, timer, the pre-raid countdown and the result panel (RaidHud.uxml).
    [RequireComponent(typeof(UIDocument))]
    public class RaidHud : MonoBehaviour
    {
        VisualElement hpFill, countdown, resultWrap, resultCard, resultRows, parry, defender, top, sub;
        Label hpText, timer, warning, countdownNumber, defenderName, defenderLevel, resultVs;
        Label resultTier, resultReason, resultHealth, resultGold, resultGlimmerite;
        Button back, retry;
        int shownHealth = -1, shownSeconds = -1, shownCount = -1;
        bool hasDefender;
        int shownParry = -1; // parry bar fill in percent
        VisualElement parryFill;

        public event Action BackClicked, RetryClicked;

        void Awake()
        {
            var root = GetComponent<UIDocument>().rootVisualElement;
            root.pickingMode = PickingMode.Ignore;
            hpFill = root.Q("hp-fill");
            hpText = root.Q<Label>("hp-text");
            timer = root.Q<Label>("timer");
            warning = root.Q<Label>("warning");
            countdown = root.Q("countdown");
            countdownNumber = root.Q<Label>("countdown-number");
            parry = root.Q("parry");
            parryFill = parry.Q(className: "hud-parry-fill");
            top = root.Q("hud-top");
            sub = root.Q("hud-sub");
            defender = root.Q("defender");
            defenderName = root.Q<Label>("defender-name");
            defenderLevel = root.Q<Label>("defender-level");
            resultVs = root.Q<Label>("result-vs");
            resultWrap = root.Q("result");
            resultCard = resultWrap.Q(className: "hud-result");
            resultRows = root.Q("result-rows");
            resultTier = root.Q<Label>("result-tier");
            resultReason = root.Q<Label>("result-reason");
            resultHealth = root.Q<Label>("result-health");
            resultGold = root.Q<Label>("result-gold");
            resultGlimmerite = root.Q<Label>("result-glimmerite");
            back = root.Q<Button>("back");
            back.clicked += () => BackClicked?.Invoke();
            retry = root.Q<Button>("retry");
            retry.clicked += () => RetryClicked?.Invoke();
        }

        public void SetHealth(int health, int max)
        {
            if (health == shownHealth) return;
            shownHealth = health;
            hpText.text = $"{health} / {max}";
            float pct = max > 0 ? 100f * health / max : 0f;
            hpFill.style.width = Length.Percent(pct);
            hpFill.EnableInClassList("low", pct < 33f);
        }

        public void SetTimeLeft(int seconds)
        {
            if (seconds == shownSeconds) return;
            shownSeconds = seconds;
            timer.text = $"{seconds / 60}:{seconds % 60:00}";
        }

        /// Who is being raided, shown on the pre-raid screen. Null: the screen shows just the countdown.
        public void SetDefender(RaidDefender d)
        {
            hasDefender = d != null && !string.IsNullOrEmpty(d.name);
            if (hasDefender)
            {
                defenderName.text = d.name;
                defenderLevel.text = $"Defense level {d.defenseLevel}";
            }
            defender.EnableInClassList("hidden", !hasDefender || shownCount <= 0);
        }

        /// fill 0..1: 1 when a parry press would be accepted; refills during recovery and cooldown.
        public void SetParry(float fill)
        {
            int pct = Mathf.Clamp(Mathf.RoundToInt(fill * 100f), 0, 100);
            if (pct == shownParry) return;
            shownParry = pct;
            parryFill.style.width = Length.Percent(pct);
            parry.EnableInClassList("ready", pct == 100);
        }

        /// count > 0: the pre-raid screen (dims the shaft, hides the HUD). 0: "Go" over the shaft. -1: hidden.
        public void SetCountdown(int count)
        {
            if (count == shownCount) return;
            shownCount = count;
            bool counting = count > 0;
            countdown.EnableInClassList("hidden", count < 0);
            countdown.EnableInClassList("cover", counting);
            countdownNumber.text = counting ? count.ToString() : "Go";
            defender.EnableInClassList("hidden", !hasDefender || !counting);
            top.style.visibility = counting ? Visibility.Hidden : Visibility.Visible;
            sub.style.visibility = counting ? Visibility.Hidden : Visibility.Visible;
        }

        public void ShowWarning(string message)
        {
            warning.text = message;
            warning.RemoveFromClassList("hidden");
            warning.schedule.Execute(() => warning.AddToClassList("hidden")).StartingIn(5000);
        }

        public void ShowSending(string message)
        {
            SetCountdown(-1);
            resultWrap.RemoveFromClassList("hidden");
            resultTier.text = "Raid over";
            resultCard.RemoveFromClassList("failed");
            resultReason.text = message;
            resultRows.AddToClassList("hidden");
            back.AddToClassList("hidden");
            retry.AddToClassList("hidden");
        }

        /// fallback: the defender from the start response, if the result doesn't carry one.
        public void ShowResult(RaidResult r, RaidDefender fallback = null)
        {
            var d = r.defender ?? fallback;
            resultVs.EnableInClassList("hidden", d == null || string.IsNullOrEmpty(d.name));
            if (d != null) resultVs.text = "vs " + d.name;
            SetCountdown(-1);
            resultWrap.RemoveFromClassList("hidden");
            resultCard.EnableInClassList("failed", r.tier == "failed");
            resultTier.text = TierName(r.tier);
            resultReason.text = ReasonText(r.reason);
            resultRows.RemoveFromClassList("hidden");
            resultHealth.text = r.remainingHealth.HasValue ? $"{r.remainingHealth} / {r.maxHealth} ({r.pct}%)" : "—";
            resultGold.text = "+" + Parse(r.rewards?.gold).ToString("N0");
            resultGlimmerite.text = "+" + Parse(r.rewards?.glimmerite).ToString("N0");
            back.RemoveFromClassList("hidden");
            retry.AddToClassList("hidden");
        }

        /// canRetry: show a Retry button next to Back (the finish failed for a reason that may pass).
        public void ShowError(string message, bool canRetry = false)
        {
            SetCountdown(-1);
            resultWrap.RemoveFromClassList("hidden");
            resultCard.AddToClassList("failed");
            resultTier.text = "Raid not counted";
            resultReason.text = message;
            resultRows.AddToClassList("hidden");
            back.RemoveFromClassList("hidden");
            retry.EnableInClassList("hidden", !canRetry);
        }

        static BigInteger Parse(string s) => string.IsNullOrEmpty(s) ? BigInteger.Zero : BigInteger.Parse(s);

        static string TierName(string tier) => tier switch
        {
            "full" => "Full clear",
            "clear" => "Clear",
            "scraped" => "Scraped through",
            _ => "Failed",
        };

        static string ReasonText(string reason) => reason switch
        {
            "exit" => "Reached the exit",
            "health" => "Out of health",
            "time" => "Out of time",
            "expired" => "Expired before it was finished",
            "late" => "Took too long (paused or lost connection)",
            "rejected" => "The run couldn't be verified",
            _ => "",
        };
    }
}
