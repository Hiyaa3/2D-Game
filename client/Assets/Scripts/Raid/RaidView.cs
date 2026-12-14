using System.Collections.Generic;
using RaidSim;
using UnityEngine;

namespace IdleGame.Raids
{
    // Draws the simulation. Read-only: nothing here feeds back into the Raid, so floats are fine.
    // World units: 1 tile = 1 unit. Column c spans x [c, c+1]; row r (y down in the sim) spans y [19-r, 20-r].
    public class RaidView : MonoBehaviour
    {
        [SerializeField] Camera cam;
        // Unlit, so the raid doesn't depend on a 2D light in some other loaded scene.
        [SerializeField] Material spriteMaterial;
        [SerializeField] Sprite rock, plank, pit, exit, raider, spikes, stamperBase, stamperHead, vent, steam, pixel;
        // Slice 6.2: wall traps, their shots, and parry feedback.
        [SerializeField] Sprite rivetGun, tripleNailer, rivet, nail, parryArc, spark, stunStars, raiderFlash;

        static readonly Color Page = new Color32(22, 21, 19, 255);
        static readonly Color Shaft = new Color32(30, 28, 25, 255);
        static readonly Color Gold = new Color32(232, 182, 76, 255);
        static readonly Color Dim = new Color(0.62f, 0.6f, 0.58f, 1f);
        static readonly Color Hurt = new Color32(229, 72, 77, 255);
        static readonly Color StunnedTint = new Color(0.34f, 0.34f, 0.37f, 1f);
        static readonly Color RecoveryTint = new Color(0.58f, 0.56f, 0.6f, 1f);
        static readonly Color Clear = new Color(1f, 1f, 1f, 0f);

        const float Sub = Rules.TileSize;

        class TrapView
        {
            public TrapState State;
            public SpriteRenderer Body, Head, Steam, Muzzle, Stars;
            public Vector3 Center;
        }

        // Projectiles: a fixed pool, one slot per live projectile in the raider's room. The sim creates a new
        // ProjectileState per shot, so a slot follows its object; a new shot takes a fresh slot (no streaks).
        const int MaxShots = Rules.MaxProjectiles;
        readonly SpriteRenderer[] shots = new SpriteRenderer[MaxShots];
        readonly ProjectileState[] shotOwner = new ProjectileState[MaxShots];
        readonly Vector2[] shotPrev = new Vector2[MaxShots], shotCur = new Vector2[MaxShots];
        readonly bool[] shotSeen = new bool[MaxShots];

        SpriteRenderer arcRenderer, flashRenderer, sparkRenderer, screenFlash;
        float flashUntil, sparkUntil, sparkScale, screenFlashUntil;
        const float FlashSeconds = 0.12f, SparkSeconds = 0.16f, ScreenFlashSeconds = 0.14f;
        AudioSource audioSource;
        AudioClip perfectClip, parryClip;

        // The clips are made per raid at runtime, so free them with the scene.
        void OnDestroy()
        {
            if (perfectClip != null) Destroy(perfectClip);
            if (parryClip != null) Destroy(parryClip);
        }

        readonly List<TrapView> traps = new List<TrapView>();
        Transform tilesRoot;
        SpriteRenderer raiderRenderer;
        Vector2 prevPos, curPos;
        int builtRoom = -1, exitRoom = -1;
        SpriteRenderer exitRenderer;
        float hurtUntil;
        Raid raid;

        public void Build(Raid r)
        {
            raid = r;
            if (cam != null) cam.backgroundColor = Page;
            Add("Shaft", pixel, new Vector3(Rules.RoomColumns / 2f, Rules.RoomRows / 2f, 0), -10, Shaft)
                .transform.localScale = new Vector3(Rules.RoomColumns, Rules.RoomRows, 1);
            BuildRoom(r.Raider.Room);
            raiderRenderer = Add("Raider", raider, Vector3.zero, 5, Color.white);
            flashRenderer = Add("RaiderFlash", raiderFlash, Vector3.zero, 6, Clear);
            arcRenderer = Add("ParryArc", parryArc, Vector3.zero, 7, Color.white);
            arcRenderer.enabled = false;
            sparkRenderer = Add("ParrySpark", spark, Vector3.zero, 8, Clear);
            screenFlash = Add("ScreenFlash", pixel, Vector3.zero, 50, Clear);
            screenFlash.transform.localScale = new Vector3(80f, 80f, 1f);
            for (int i = 0; i < MaxShots; i++)
            {
                shots[i] = Add("Shot", rivet, Vector3.zero, 4, Color.white);
                shots[i].enabled = false;
            }
            BuildAudio();
            curPos = prevPos = RaiderPos();
            SyncShots();
            Render(0f, -Rules.TicksPerSecond * 3);
        }

        void BuildRoom(int room)
        {
            builtRoom = room;
            if (tilesRoot != null) Destroy(tilesRoot.gameObject);
            tilesRoot = new GameObject("Tiles").transform;
            tilesRoot.SetParent(transform, false);
            traps.Clear();

            for (int row = 0; row < Rules.RoomRows; row++)
            {
                for (int col = 0; col < Rules.RoomColumns; col++)
                {
                    Sprite s = null;
                    switch (raid.TileAt(room, col, row))
                    {
                        case '#': s = rock; break;
                        case '=': s = plank; break;
                        case '_': s = pit; break;
                    }
                    if (s != null) Add("Tile", s, TileCenter(col, row), 0, Color.white, tilesRoot);
                }
            }

            // The exit sprite lives outside tilesRoot (it's set once from the snapshot); show it only in its room.
            if (exitRenderer != null) exitRenderer.enabled = room == exitRoom;

            for (int i = 0; i < raid.Traps.Count; i++)
            {
                var t = raid.Traps[i];
                if (t.Room != room) continue;
                var v = new TrapView { State = t, Center = TileCenter(t.X, t.Y) };
                switch (t.Type)
                {
                    case TrapTypes.RebarSpikes:
                        v.Body = Add("Spikes", spikes, v.Center, 2, Color.white, tilesRoot);
                        break;
                    case TrapTypes.OreStamper:
                        v.Head = Add("StamperHead", stamperHead, v.Center, -1, Color.white, tilesRoot);
                        v.Body = Add("StamperBase", stamperBase, v.Center, 2, Color.white, tilesRoot);
                        break;
                    case TrapTypes.SteamVent:
                        v.Steam = Add("Steam", steam, v.Center + new Vector3(0, 0.5f, 0), 6, Color.white, tilesRoot);
                        v.Body = Add("Vent", vent, v.Center, 2, Color.white, tilesRoot);
                        break;
                    case TrapTypes.RivetGun:
                    case TrapTypes.TripleNailer:
                        // Drawn facing right with the mounting plate on the left; flipped to sit on a right-hand wall.
                        v.Body = Add("WallTrap", t.Type == TrapTypes.RivetGun ? rivetGun : tripleNailer, v.Center, 2, Color.white, tilesRoot);
                        v.Body.flipX = t.Facing < 0;
                        v.Muzzle = Add("Muzzle", spark, v.Center + new Vector3(t.Facing * 0.42f, 0, 0), 3, Clear, tilesRoot);
                        v.Stars = Add("Stunned", stunStars, v.Center + new Vector3(0, 0.55f, 0), 3, Color.white, tilesRoot);
                        v.Stars.enabled = false;
                        break;
                }
                traps.Add(v);
            }
        }

        /// Raid doesn't expose the exit, so RaidController passes it from the snapshot.
        public void SetExit(int room, int col, int row)
        {
            exitRoom = room;
            if (exitRenderer == null) exitRenderer = Add("Exit", exit, Vector3.zero, 1, Color.white);
            exitRenderer.transform.localPosition = TileCenter(col, row);
            exitRenderer.enabled = room == builtRoom;
        }

        /// Call just before each Raid.Step so the raider can be interpolated from the previous tick.
        public void BeforeStep() => prevPos = curPos;

        /// Call after each Raid.Step.
        public void AfterStep()
        {
            bool newRoom = raid.Raider.Room != builtRoom;
            if (newRoom) BuildRoom(raid.Raider.Room);
            curPos = RaiderPos();
            if (newRoom || raid.PitFallThisTick) prevPos = curPos; // new room or respawn: no streak across the room
            if (raid.HitThisTick || raid.PitFallThisTick) hurtUntil = Time.unscaledTime + 0.15f;
            SyncShots();

            float now = Time.unscaledTime;
            if (raid.PerfectParryThisTick)
            {
                // The sim then holds still for Rules.HitStopTicks; the view just renders the frozen state.
                flashUntil = now + FlashSeconds;
                screenFlashUntil = now + ScreenFlashSeconds;
                sparkUntil = now + SparkSeconds;
                sparkScale = 1.4f;
                audioSource.PlayOneShot(perfectClip);
            }
            else if (raid.ParryThisTick)
            {
                sparkUntil = now + SparkSeconds;
                sparkScale = 0.9f;
                audioSource.PlayOneShot(parryClip);
            }
        }

        void SyncShots()
        {
            var list = raid.Projectiles;
            for (int s = 0; s < MaxShots; s++) shotSeen[s] = false;

            // Shots that were already drawn: move their previous position along.
            for (int i = 0; i < list.Count; i++)
            {
                var p = list[i];
                int s = SlotOf(p);
                if (s < 0) continue;
                shotSeen[s] = p.Room == builtRoom;
                shotPrev[s] = shotCur[s];
                shotCur[s] = ShotPos(p);
            }
            // Gone (removed, or the raider changed rooms): free the slot.
            for (int s = 0; s < MaxShots; s++)
            {
                if (shotSeen[s] || shotOwner[s] == null) continue;
                shotOwner[s] = null;
                shots[s].enabled = false;
            }
            // New shots in this room: a free slot, snapped to where they are.
            for (int i = 0; i < list.Count; i++)
            {
                var p = list[i];
                if (p.Room != builtRoom || SlotOf(p) >= 0) continue;
                int s = FreeSlot();
                if (s < 0) break;
                shotOwner[s] = p;
                shotSeen[s] = true;
                shotPrev[s] = shotCur[s] = ShotPos(p);
                shots[s].sprite = raid.Traps[p.TrapIndex].Type == TrapTypes.TripleNailer ? nail : rivet;
                shots[s].enabled = true;
            }
        }

        int SlotOf(ProjectileState p)
        {
            for (int s = 0; s < MaxShots; s++) if (ReferenceEquals(shotOwner[s], p)) return s;
            return -1;
        }

        int FreeSlot()
        {
            for (int s = 0; s < MaxShots; s++) if (shotOwner[s] == null) return s;
            return -1;
        }

        static Vector2 ShotPos(ProjectileState p) => new Vector2(
            (p.X + Rules.ProjectileWidth / 2f) / Sub,
            Rules.RoomRows - (p.Y + Rules.ProjectileHeight / 2f) / Sub);

        /// alpha: how far we are between the last simulated tick and the next (accumulator / tick length).
        /// previewTick: during the pre-raid preview, the (negative) tick whose trap phases to show; null once running.
        public void Render(float alpha, int? previewTick)
        {
            FitCamera();

            float now = Time.unscaledTime;
            var r = raid.Raider;
            var p = Vector2.Lerp(prevPos, curPos, alpha);
            var pos = new Vector3(p.x, p.y, 0);
            bool recovering = r.Parry == ParryState.Recovery;
            // Recovery after a missed parry: the raider keeps running but can't jump or parry yet, so it's only dimmed.
            raiderRenderer.transform.localPosition = pos;
            raiderRenderer.flipX = r.Facing < 0;
            var c = now < hurtUntil ? Hurt : recovering ? RecoveryTint : Color.white;
            if (r.Invulnerable > 0 && (raid.Tick / 4) % 2 == 0) c.a = 0.35f;
            raiderRenderer.color = c;

            flashRenderer.transform.localPosition = pos;
            flashRenderer.flipX = r.Facing < 0;
            flashRenderer.color = new Color(1f, 1f, 1f, Mathf.Clamp01((flashUntil - now) / FlashSeconds));

            // Stance: a shield arc in front; it brightens in the perfect window (the last ticks of the stance).
            bool stance = r.Parry == ParryState.Stance;
            arcRenderer.enabled = stance;
            if (stance)
            {
                arcRenderer.transform.localPosition = pos + new Vector3(r.Facing * 0.42f, 0, 0);
                arcRenderer.flipX = r.Facing < 0;
                arcRenderer.color = new Color(1f, 1f, 1f, r.ParryTicks <= Rules.PerfectParryTicks ? 1f : 0.6f);
            }

            float sparkLeft = Mathf.Clamp01((sparkUntil - now) / SparkSeconds);
            sparkRenderer.transform.localPosition = pos + new Vector3(r.Facing * 0.5f, 0, 0);
            sparkRenderer.transform.localScale = Vector3.one * (sparkScale * (1.3f - 0.5f * sparkLeft));
            sparkRenderer.color = new Color(1f, 1f, 1f, sparkLeft);

            if (cam != null) screenFlash.transform.position = new Vector3(cam.transform.position.x, cam.transform.position.y, 0);
            screenFlash.color = new Color(1f, 0.97f, 0.9f, 0.18f * Mathf.Clamp01((screenFlashUntil - now) / ScreenFlashSeconds));

            for (int s = 0; s < MaxShots; s++)
            {
                var owner = shotOwner[s];
                if (owner == null) continue;
                var sp = Vector2.Lerp(shotPrev[s], shotCur[s], alpha);
                shots[s].transform.localPosition = new Vector3(sp.x, sp.y, 0);
                shots[s].flipX = owner.Vx < 0;
                shots[s].color = owner.Deflected ? Gold : Color.white;
            }

            for (int i = 0; i < traps.Count; i++)
                DrawTrap(traps[i], previewTick.HasValue ? PreviewPhase(traps[i].State, previewTick.Value) : traps[i].State.Phase);
        }

        void DrawTrap(TrapView v, TrapPhase phase)
        {
            if (v.Muzzle != null)
            {
                DrawWallTrap(v, phase);
                return;
            }
            float shake = phase == TrapPhase.Telegraph ? Mathf.Sin(Time.unscaledTime * 70f) * 0.04f : 0f;
            var glow = phase == TrapPhase.Telegraph ? Color.Lerp(Color.white, Gold, 0.5f + 0.5f * Mathf.Sin(Time.unscaledTime * 18f)) : phase == TrapPhase.Idle ? Dim : Color.white;
            v.Body.color = glow;
            v.Body.transform.localPosition = v.Center + new Vector3(shake, 0, 0);

            if (v.Head != null)
            {
                // Piston down inside the floor while idle, up (filling its tile) while active.
                float y = phase == TrapPhase.Active ? 0f : phase == TrapPhase.Telegraph ? -0.62f : -0.72f;
                v.Head.transform.localPosition = v.Center + new Vector3(shake, y, 0);
                v.Head.color = glow;
            }

            if (v.Steam != null)
            {
                bool on = phase != TrapPhase.Idle;
                v.Steam.enabled = on;
                if (on)
                {
                    // Telegraph: a low wisp. Active: the full 2-tile column (the hazard box).
                    float h = phase == TrapPhase.Active ? 1f : 0.25f;
                    v.Steam.transform.localScale = new Vector3(1f, h, 1f);
                    v.Steam.transform.localPosition = v.Center + new Vector3(shake, -0.5f + h, 0);
                    v.Steam.color = new Color(1f, 1f, 1f, phase == TrapPhase.Active ? 0.95f : 0.45f);
                }
            }
        }

        // Rivet gun / triple nailer: muzzle flash while telegraphing, a bright flash while firing,
        // and dimmed with a few still stars while stunned by a perfect parry.
        void DrawWallTrap(TrapView v, TrapPhase phase)
        {
            float t = Time.unscaledTime;
            bool stunned = phase == TrapPhase.Stunned;
            v.Body.color = stunned ? StunnedTint
                : phase == TrapPhase.Telegraph ? Color.Lerp(Color.white, Gold, 0.35f + 0.35f * Mathf.Sin(t * 18f))
                : phase == TrapPhase.Idle ? Dim : Color.white;
            v.Body.transform.localPosition = v.Center + new Vector3(0, phase == TrapPhase.Telegraph ? Mathf.Sin(t * 70f) * 0.025f : 0f, 0);
            // Stunned: the barrel droops (a still pose, no bounce).
            v.Body.transform.localRotation = stunned ? Quaternion.Euler(0, 0, -12f * v.State.Facing) : Quaternion.identity;

            float a = 0f, scale = 0.5f;
            if (phase == TrapPhase.Telegraph) { a = 0.45f + 0.3f * Mathf.Sin(t * 30f); scale = 0.45f; }
            else if (phase == TrapPhase.Active && JustFired(v.State)) { a = 1f; scale = 0.8f; }
            v.Muzzle.color = new Color(1f, 1f, 1f, a);
            v.Muzzle.transform.localScale = new Vector3(scale, scale, 1f);

            v.Stars.enabled = stunned;
            if (stunned)
            {
                // Fade out over the last third of a second so the reload doesn't come as a surprise.
                int left = v.State.Phase == TrapPhase.Stunned ? v.State.StunTicks : 0;
                v.Stars.color = new Color(1f, 1f, 1f, Mathf.Clamp01(left / 20f));
            }
        }

        // The firing flash shows only on shot ticks (and the two after, so it's visible): a shot from this trap
        // that has just spawned. Read from the sim rather than copying the burst timings.
        bool JustFired(TrapState trap)
        {
            var list = raid.Projectiles;
            for (int i = 0; i < list.Count; i++)
            {
                var p = list[i];
                if (p.Age <= 3 && !p.Deflected && ReferenceEquals(raid.Traps[p.TrapIndex], trap)) return true;
            }
            return false;
        }

        // The preview runs the trap cycles for the ticks before 0 so they flow straight into the raid.
        static TrapPhase PreviewPhase(TrapState t, int tick)
        {
            int pos = (tick + t.Offset + t.Jitter) % t.Cycle;
            if (pos < 0) pos += t.Cycle;
            return t.PhaseAt(pos);
        }

        // Two short procedural sounds (no assets): a bright ring for a perfect parry, a dull tick for a normal one.
        void BuildAudio()
        {
            audioSource = gameObject.AddComponent<AudioSource>();
            audioSource.playOnAwake = false;
            audioSource.spatialBlend = 0f;
            audioSource.volume = 0.35f;
            perfectClip = Tone("PerfectParry", 0.22f, 1568f, 2349f, 16f, 0.5f);
            parryClip = Tone("Parry", 0.08f, 392f, 784f, 50f, 0.7f);
        }

        static AudioClip Tone(string name, float seconds, float f1, float f2, float decay, float noise)
        {
            const int rate = 44100;
            int n = (int)(seconds * rate);
            var data = new float[n];
            var rng = new System.Random(7);
            for (int i = 0; i < n; i++)
            {
                float t = (float)i / rate;
                float env = Mathf.Exp(-t * decay) * Mathf.Clamp01(t * 2000f);
                float click = t < 0.004f ? ((float)rng.NextDouble() * 2f - 1f) * noise : 0f;
                data[i] = (Mathf.Sin(2f * Mathf.PI * f1 * t) * 0.6f + Mathf.Sin(2f * Mathf.PI * f2 * t) * 0.25f) * env + click;
            }
            var clip = AudioClip.Create(name, n, 1, rate, false);
            clip.SetData(data, 0);
            return clip;
        }

        // Fit the 12 x 20 room in portrait, leaving a strip above it for the HUD.
        void FitCamera()
        {
            if (cam == null) return;
            float aspect = cam.aspect > 0 ? cam.aspect : 9f / 16f;
            float half = Mathf.Max(11.2f, 6.3f / aspect);
            cam.orthographicSize = half;
            cam.transform.position = new Vector3(Rules.RoomColumns / 2f, half - 0.3f, -10f);
        }

        Vector2 RaiderPos()
        {
            var r = raid.Raider;
            return new Vector2(r.CenterX / Sub, Rules.RoomRows - r.CenterY / Sub);
        }

        static Vector3 TileCenter(int col, int row) => new Vector3(col + 0.5f, Rules.RoomRows - row - 0.5f, 0);

        SpriteRenderer Add(string name, Sprite sprite, Vector3 pos, int order, Color color, Transform parent = null)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent != null ? parent : transform, false);
            go.transform.localPosition = pos;
            var sr = go.AddComponent<SpriteRenderer>();
            sr.sprite = sprite;
            if (spriteMaterial != null) sr.sharedMaterial = spriteMaterial;
            sr.sortingOrder = order;
            sr.color = color;
            return sr;
        }
    }
}
