using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using IdleGame.Api;
using UnityEngine;
using UnityEngine.UIElements;

namespace IdleGame
{
    // Battle tab: stage progress, hero vs the next enemy, and boss fight playback.
    // The server decides every fight; this only replays its log.
    public partial class GameManager
    {
        Label stageTitle, stageStatus, heroHealth, heroStats, enemyName, enemyHealth, enemyStats;
        VisualElement checkpoint, heroHp, enemyHp, fightLogCard, fightLog;
        Button fightButton;
        float nextClearLocal = float.MaxValue; // Time.realtimeSinceStartup when the next stage clears
        bool playing;

        void InitBattle()
        {
            stageTitle = root.Q<Label>("stage-title");
            stageStatus = root.Q<Label>("stage-status");
            checkpoint = root.Q("checkpoint");
            heroHealth = root.Q<Label>("hero-health");
            heroStats = root.Q<Label>("hero-stats");
            enemyHealth = root.Q<Label>("enemy-health");
            fightLogCard = root.Q("fight-log-card");
            fightLog = root.Q("fight-log");
            heroHp = root.Q("hero-hp");
            enemyName = root.Q<Label>("enemy-name");
            enemyStats = root.Q<Label>("enemy-stats");
            enemyHp = root.Q("enemy-hp");
            fightButton = root.Q<Button>("fight");
            fightButton.clicked += () => _ = Run(FightBoss);
        }

        void RenderBattle(GameState s)
        {
            var c = s.combat;
            stageTitle.text = $"Stage {c.nextStage}";

            // One step per stage up to the next boss; the boss step is wider.
            checkpoint.Clear();
            var first = (c.nextStage - 1) / c.bossEvery * c.bossEvery + 1;
            for (var stage = first; stage < first + c.bossEvery; stage++)
            {
                var step = Styled(new VisualElement(), "checkpoint-step");
                step.EnableInClassList("done", stage <= c.stage);
                step.EnableInClassList("boss", stage % c.bossEvery == 0);
                checkpoint.Add(step);
            }

            nextClearLocal = c.nextClearAt.HasValue
                ? syncedAt + (float)(c.nextClearAt.Value - s.serverTime).TotalSeconds
                : float.MaxValue;
            fightButton.EnableInClassList("hidden", c.status != "boss");
            if (!playing) ShowFighters(s.hero, c.enemies, 0, s.hero.health, c.enemies[0].health);
        }

        void ShowFighters(Stats hero, List<Enemy> enemies, int wave, double heroHealth, double enemyHealth)
        {
            var enemy = enemies[wave];
            this.heroHealth.text = Format(heroHealth);
            heroStats.text = $"health · attack {Format(hero.attack)}";
            heroHp.style.width = Length.Percent(Percent(heroHealth, hero.health));
            enemyName.text = enemies.Count > 1 ? $"{enemy.name} · wave {wave + 1} of {enemies.Count}" : enemy.name;
            this.enemyHealth.text = Format(enemyHealth);
            enemyStats.text = $"health · attack {Format(enemy.attack)}";
            enemyHp.style.width = Length.Percent(Percent(enemyHealth, enemy.health));
        }

        void LogLine(string text) => fightLog.Add(Styled(new Label(text), "fight-log-line"));

        static float Percent(double value, double max) => max > 0 ? (float)(100 * value / max) : 0;

        void UpdateBattle()
        {
            var c = state.combat;
            stageStatus.text = c.status switch
            {
                "advancing" => $"Clears in {Math.Max(0, Mathf.CeilToInt(nextClearLocal - Time.realtimeSinceStartup))} s",
                "boss" => "Boss checkpoint · fight to continue",
                _ => "Too strong for now · upgrade your gear",
            };
            // The server clears the stage; fetch the result shortly after it should have happened.
            if (!busy && !playing && Time.realtimeSinceStartup > nextClearLocal + 0.5f)
            {
                nextClearLocal = Time.realtimeSinceStartup + RetrySeconds;
                Resync();
            }
        }

        async Task FightBoss()
        {
            var res = await api.FightBoss();
            var f = res.fight;
            var boss = f.enemies[0];
            playing = true;
            fightLog.Clear();
            fightLogCard.RemoveFromClassList("hidden");
            try
            {
                // Replay the server's log in about 3 seconds at most, noting each quarter of boss health lost.
                var delay = Mathf.Min(0.15f, 3f / Mathf.Max(1, f.attacks.Count));
                var nextQuarter = 75;
                foreach (var a in f.attacks)
                {
                    ShowFighters(f.hero, f.enemies, a.wave, a.heroHealth, a.enemyHealth);
                    while (nextQuarter >= 0 && Percent(a.enemyHealth, boss.health) <= nextQuarter)
                    {
                        LogLine(nextQuarter == 0
                            ? $"{boss.name} defeated · hero at {Format(a.heroHealth)} health"
                            : $"{boss.name} down to {nextQuarter}% · hero at {Format(a.heroHealth)} health");
                        nextQuarter -= 25;
                    }
                    await Awaitable.WaitForSecondsAsync(delay);
                }
                var last = f.attacks[^1];
                if (!f.won) LogLine($"Hero fell · {boss.name} at {Mathf.CeilToInt(Percent(last.enemyHealth, boss.health))}% health");
            }
            finally
            {
                playing = false;
            }
            Apply(res.state); // a win shows the "cleared" toast with the drop
            if (!f.won) ShowToast($"{f.enemies[0].name} won · upgrade your gear and try again", false);
        }
    }
}
