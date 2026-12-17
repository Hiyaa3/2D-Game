using System;
using System.Threading.Tasks;
using IdleGame.Api;
using IdleGame.Raids;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UIElements;

namespace IdleGame
{
    // Raids tab: torches, glimmerite and the button that starts a raid (PHASE6.md slice 6.1).
    // The raid itself runs in the additive Raid scene (Scripts/Raid/RaidController.cs).
    public partial class GameManager
    {
        const string RaidScene = "Raid";

        Label torchCount, torchNext, glimmeriteCount;
        VisualElement torchPips;
        Button raidButton;
        float nextTorchLocal = float.MaxValue; // Time.realtimeSinceStartup when the next torch arrives
        bool torchResyncAsked, raiding;
        const float ActiveRaidPollSeconds = 15f;
        float nextActivePollAt;
        Camera hiddenCamera;

        void InitRaids()
        {
            torchCount = root.Q<Label>("torches");
            torchNext = root.Q<Label>("torch-next");
            glimmeriteCount = root.Q<Label>("glimmerite");
            torchPips = root.Q("torch-pips");
            raidButton = root.Q<Button>("raid-start");
            raidButton.clicked += () => _ = Run(StartRaid);
        }

        void RenderRaids(GameState s)
        {
            var r = s.raids;
            if (r == null) return;
            var torches = Amount.Of(s.resources, "torches");
            torchCount.text = $"{torches} of {r.maxTorches}";
            glimmeriteCount.text = $"{Format(Amount.Of(s.resources, "glimmerite"))} glimmerite";

            torchPips.Clear();
            for (var i = 0; i < r.maxTorches; i++)
                { var pip = Styled(new VisualElement(), "checkpoint-step"); pip.EnableInClassList("done", i < torches); torchPips.Add(pip); }

            nextTorchLocal = r.nextTorchAt.HasValue
                ? syncedAt + (float)(r.nextTorchAt.Value - s.serverTime).TotalSeconds
                : float.MaxValue;
            torchResyncAsked = false;
            nextActivePollAt = syncedAt + ActiveRaidPollSeconds;

            var active = !string.IsNullOrEmpty(r.activeRaidId);
            // Every raid, the preset first ones included, reads as a raid on a rival (owner decision).
            raidButton.text = active
                ? "Unfinished raid · counts as failed, frees up within 3 min"
                : "Raid a rival shaft · 1 torch";
            raidButton.SetEnabled(!active && torches >= 1);
        }

        // Display only: count down to the next torch from the server's time. When it's due, ask the server.
        void UpdateRaids()
        {
            if (state?.raids == null) return;
            // An unfinished raid (e.g. the app was closed mid-raid) settles on the server within 2 minutes.
            if (!string.IsNullOrEmpty(state.raids.activeRaidId) && !busy && Time.realtimeSinceStartup >= nextActivePollAt)
            {
                nextActivePollAt = Time.realtimeSinceStartup + ActiveRaidPollSeconds;
                Resync();
            }
            if (nextTorchLocal == float.MaxValue)
            {
                torchNext.text = "Torches full";
                return;
            }
            var left = nextTorchLocal - Time.realtimeSinceStartup;
            if (left > 0)
            {
                var t = TimeSpan.FromSeconds(Math.Ceiling(left));
                torchNext.text = $"Next torch in {(int)t.TotalMinutes}:{t.Seconds:00}";
            }
            else
            {
                torchNext.text = "Next torch arriving…";
                if (!torchResyncAsked && !busy && !raiding)
                {
                    torchResyncAsked = true;
                    Resync();
                }
            }
        }

        async Task StartRaid()
        {
            if (raiding) return;
            var res = await api.StartRaid();
            Apply(res.state);
            var load = SceneManager.LoadSceneAsync(RaidScene, LoadSceneMode.Additive);
            if (load == null)
            {
                // Scene missing from Build Settings. The raid will expire as a failure on the server.
                throw new InvalidOperationException("Raid scene is not in Build Settings");
            }
            // The scene's RaidController reads the session in Start, after the load completes.
            RaidSession.Begin(res.raid, api, OnRaidDone);
            raiding = true;
            root.style.display = DisplayStyle.None;
            hiddenCamera = Camera.main;
            await load;
            // The raid scene has its own camera; stop rendering the main one underneath it.
            if (hiddenCamera != null) hiddenCamera.enabled = false;
        }

        // Back from the raid scene. The finish result may be minutes old by now, so re-sync instead of applying it.
        async void OnRaidDone()
        {
            try
            {
                var unload = SceneManager.UnloadSceneAsync(RaidScene);
                if (unload != null) await unload;
            }
            finally
            {
                if (hiddenCamera != null) hiddenCamera.enabled = true;
                root.style.display = DisplayStyle.Flex;
                raiding = false;
                Resync();
            }
        }
    }
}
