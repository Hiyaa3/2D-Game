using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.EnhancedTouch;
using Touch = UnityEngine.InputSystem.EnhancedTouch.Touch;

namespace IdleGame.Raids
{
    // Screen-zone input (PHASE6.md D3): touch-down on the left half = jump, on the right half = parry.
    // Several touches in one frame can give both; RaidRecorder then keeps the parry (one input per tick).
    // In the Editor also: a left click on either half, Space = jump, P or K = parry.
    public class RaidInput : MonoBehaviour
    {
        void OnEnable() => EnhancedTouchSupport.Enable();
        void OnDisable() => EnhancedTouchSupport.Disable();

        /// What was pressed since the last frame. Call once per frame.
        public void Poll(out bool jump, out bool parry)
        {
            jump = parry = false;
            float half = Screen.width * 0.5f;
            var touches = Touch.activeTouches;
            for (int i = 0; i < touches.Count; i++)
            {
                if (!touches[i].began) continue;
                if (touches[i].screenPosition.x < half) jump = true;
                else parry = true;
            }
#if UNITY_EDITOR
            var mouse = Mouse.current;
            if (mouse != null && mouse.leftButton.wasPressedThisFrame)
            {
                if (mouse.position.ReadValue().x < half) jump = true;
                else parry = true;
            }
            var keyboard = Keyboard.current;
            if (keyboard != null)
            {
                if (keyboard.spaceKey.wasPressedThisFrame) jump = true;
                if (keyboard.pKey.wasPressedThisFrame || keyboard.kKey.wasPressedThisFrame) parry = true;
            }
#endif
        }
    }
}
