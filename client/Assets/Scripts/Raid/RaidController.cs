using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using IdleGame.Api;
using RaidSim;
using UnityEngine;

namespace IdleGame.Raids
{
    // Runs one raid (PHASE6.md §6.3): a 3 s preview, then the fixed 60 Hz loop, then POST finish.
    // The phone only plays it; the server replays the recorded inputs and its result is the official one.
    public class RaidController : MonoBehaviour
    {
        [SerializeField] RaidView view;
        [SerializeField] RaidInput input;
        [SerializeField] RaidHud hud;

        const float TickSeconds = 1f / Rules.TicksPerSecond;
        const float MaxFrameSeconds = 0.25f;
        const float PreviewSeconds = 3f;
        const float GoSeconds = 0.6f;

        enum Phase { Preview, Running, Finishing, Done }

        Phase phase;
        RaidRecorder rec;
        StartedRaid started;
        ApiClient api;
        RaidFinishBody finishBody;
        float accumulator, previewElapsed, runElapsed, retryUntil;
        bool paused, dropNextFrame;
        int previousFrameRate;

        void Start()
        {
            previousFrameRate = Application.targetFrameRate;
            Application.targetFrameRate = 60;
            hud.BackClicked += Back;
            hud.RetryClicked += () => { if (phase == Phase.Done && finishBody != null) _ = SendFinish(); };
            // Automatic finish retries stop at the raid's expiry (113 s on the server; counted locally from now).
            // A finish that arrives over 20 s after the run ended is settled as "late", but the server still
            // returns that result, so retrying until expiry is what shows the player the outcome.
            retryUntil = Time.realtimeSinceStartup + 115f;

            started = RaidSession.Raid;
            api = RaidSession.Api;
            if (started == null)
            {
                phase = Phase.Done;
                hud.ShowError("No raid to play. Start one from the Raids tab.");
                return;
            }

            try
            {
                rec = new RaidRecorder(started.snapshot, started.seed, started.maxHealth);
            }
            catch (ArgumentException e)
            {
                phase = Phase.Done;
                hud.ShowError("This raid couldn't be loaded: " + e.Message);
                Debug.LogException(e);
                return;
            }

            view.Build(rec.Raid);
            var exit = started.snapshot.Exit;
            view.SetExit(exit.Room, exit.X, exit.Y);
            hud.SetHealth(rec.Raid.Raider.Health, rec.Raid.Raider.MaxHealth);
            hud.SetTimeLeft(Rules.TimeLimitTicks / Rules.TicksPerSecond);
            // The pre-raid screen shows who is being raided and the countdown over the dimmed dungeon.
            hud.SetDefender(started.defender);
            hud.SetParry(1f);
            hud.SetCountdown(3);
            phase = Phase.Preview;
        }

        void OnDestroy() => Application.targetFrameRate = previousFrameRate;

        void OnApplicationPause(bool pause)
        {
            if (pause)
            {
                paused = true;
                return;
            }
            if (!paused) return;
            paused = false;
            // No catching up: the time spent in the background is dropped.
            accumulator = 0f;
            dropNextFrame = true;
            if (phase == Phase.Preview || phase == Phase.Running)
                hud.ShowWarning("Raid paused. Raids are timed by the server: a pause of more than about 15 seconds fails the raid.");
        }

        void Update()
        {
            if (paused || rec == null) return;
            float dt = dropNextFrame ? 0f : Mathf.Min(Time.unscaledDeltaTime, MaxFrameSeconds);
            dropNextFrame = false;

            switch (phase)
            {
                case Phase.Preview:
                    previewElapsed += dt;
                    // Inputs are ignored during the preview, but read them so a held tap doesn't carry over.
                    input.Poll(out _, out _);
                    int previewTicks = Mathf.Min((int)(previewElapsed * Rules.TicksPerSecond), (int)(PreviewSeconds * Rules.TicksPerSecond));
                    hud.SetCountdown(Mathf.Max(1, 3 - (int)previewElapsed));
                    view.Render(0f, previewTicks - (int)(PreviewSeconds * Rules.TicksPerSecond));
                    if (previewElapsed >= PreviewSeconds)
                    {
                        phase = Phase.Running;
                        accumulator = 0f;
                        hud.SetCountdown(0);
                    }
                    break;

                case Phase.Running:
                    // Both in one frame (two thumbs): the recorder keeps the parry.
                    input.Poll(out bool jump, out bool parry);
                    if (jump) rec.Press(Rules.ActionJump);
                    if (parry) rec.Press(Rules.ActionParry);
                    accumulator += dt;
                    runElapsed += dt;
                    while (accumulator >= TickSeconds && rec.Running)
                    {
                        view.BeforeStep();
                        rec.Step();
                        view.AfterStep();
                        accumulator -= TickSeconds;
                    }
                    if (runElapsed >= GoSeconds) hud.SetCountdown(-1);
                    view.Render(rec.Running ? accumulator / TickSeconds : 1f, null);
                    hud.SetHealth(rec.Raid.Raider.Health, rec.Raid.Raider.MaxHealth);
                    hud.SetParry(ParryFill(rec.Raid));
                    hud.SetTimeLeft((Rules.TimeLimitTicks - rec.Raid.Tick + Rules.TicksPerSecond - 1) / Rules.TicksPerSecond);
                    if (!rec.Running)
                    {
                        Finish();
                    }
                    break;

                default:
                    view.Render(1f, null);
                    break;
            }
        }

        void Finish()
        {
            // Built once and kept, so a failed send can be retried with exactly the same run.
            finishBody = new RaidFinishBody
            {
                inputs = new List<RaidInputEvent>(rec.Inputs.Count),
                checksums = new List<uint>(rec.Checksums),
            };
            foreach (var e in rec.Inputs) finishBody.inputs.Add(new RaidInputEvent { tick = e.Tick, action = e.Action });
            _ = SendFinish();
        }

        // Finishing is safe to retry: for a raid that's already settled the server returns the stored result.
        // Network errors and 5xx (including BUSY) retry with backoff until the raid's expiry; 4xx never do.
        async Task SendFinish()
        {
            phase = Phase.Finishing;
            hud.ShowSending("Checking the run with the server…");
            float delay = 1f;
            while (true)
            {
                try
                {
                    var res = await api.FinishRaid(started.id, finishBody);
                    if (this == null) return;
                    if (res.result.checksumMismatchTick.HasValue)
                        Debug.LogWarning($"Raid {started.id}: client and server diverged at tick {res.result.checksumMismatchTick}");
                    hud.ShowResult(res.result, started.defender);
                    phase = Phase.Done;
                    return;
                }
                catch (ApiException e)
                {
                    if (this == null) return;
                    Debug.LogWarning($"API {e.Status} {e.Code}: {e.Message}");
                    bool retryable = e.Code == "NETWORK" || e.Status >= 500;
                    if (retryable && Time.realtimeSinceStartup + delay < retryUntil)
                    {
                        hud.ShowSending("Can't reach the server. Retrying…");
                        await Task.Delay(TimeSpan.FromSeconds(delay));
                        if (this == null) return;
                        delay = Mathf.Min(delay * 2f, 8f);
                        continue;
                    }
                    hud.ShowError(e.Message, retryable);
                    phase = Phase.Done;
                    return;
                }
                catch (Exception e)
                {
                    Debug.LogException(e);
                    if (this == null) return;
                    hud.ShowError("Something went wrong sending the raid.", true);
                    phase = Phase.Done;
                    return;
                }
            }
        }

        void Back()
        {
            if (phase != Phase.Done) return;
            phase = Phase.Finishing; // ignore double taps while unloading
            RaidSession.End();
        }

        ParryState lastParry;
        int cooldownTotal = Rules.ParryCooldownTicks;

        // Parry bar: full when a press would be accepted, empty in stance (and hit-stop), and refilling over the
        // cooldown that the last stance started (40 after a miss, counted through recovery; 10 after a normal parry).
        float ParryFill(Raid raid)
        {
            var r = raid.Raider;
            if (r.Parry == ParryState.Recovery) cooldownTotal = Rules.MistimedCooldownTicks;
            else if (r.Parry == ParryState.Cooldown && lastParry == ParryState.Stance) cooldownTotal = Rules.ParryCooldownTicks;
            lastParry = r.Parry;

            if (raid.ParryWouldBeAccepted) return 1f;
            if (r.Parry == ParryState.Recovery || r.Parry == ParryState.Cooldown)
                return Mathf.Min(0.99f, 1f - (float)r.ParryCooldown / cooldownTotal);
            return 0f;
        }
    }
}
