using System;
using IdleGame.Api;

namespace IdleGame.Raids
{
    // Hand-off between GameManager (main scene) and RaidController (the additive Raid scene).
    // Statics reset on entering Play mode (fast enter-play-mode skips the domain reload).
    [Unity.Scripting.LifecycleManagement.AutoStaticsCleanup]
    public static partial class RaidSession
    {
        public static StartedRaid Raid { get; private set; }
        public static ApiClient Api { get; private set; }
        static Action onDone;

        public static void Begin(StartedRaid raid, ApiClient api, Action done)
        {
            Raid = raid;
            Api = api;
            onDone = done;
        }

        /// Called by the raid scene's Back button. GameManager unloads the scene and re-syncs from the server.
        public static void End()
        {
            var done = onDone;
            Raid = null;
            Api = null;
            onDone = null;
            done?.Invoke();
        }
    }
}
