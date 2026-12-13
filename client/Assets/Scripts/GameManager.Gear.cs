using System.Linq;
using System.Numerics;
using IdleGame.Api;
using UnityEngine.UIElements;

namespace IdleGame
{
    // Gear tab: the six slots and every item, with Equip / Upgrade / Sell.
    // Which slot an item goes into is the server's call.
    public partial class GameManager
    {
        Label gearHero;
        VisualElement slotGrid;
        ScrollView bag;

        void InitGear()
        {
            gearHero = root.Q<Label>("gear-hero");
            slotGrid = root.Q("slots");
            bag = root.Q<ScrollView>("bag");
        }

        void RenderGear(GameState s)
        {
            gearHero.text = $"Hero · Attack {Format(s.hero.attack)} · Health {Format(s.hero.health)}";

            slotGrid.Clear();
            foreach (var slot in s.slots)
            {
                var item = s.items.FirstOrDefault(i => i.id == slot.itemId);
                var card = Styled(new VisualElement(), "card", "slot");
                card.EnableInClassList("slot-empty", item == null);
                card.Add(Styled(new Label(slot.name), "slot-name", "muted"));
                card.Add(item == null
                    ? Styled(new Label("Empty"), "slot-item", "empty")
                    : Styled(new Label($"{item.name} · +{Format(item.value)}"), "slot-item", "rarity-" + item.rarity));
                slotGrid.Add(card);
            }

            bag.Clear();
            if (s.items.Count == 0)
                bag.Add(Styled(new Label("No gear yet · cleared stages drop items"), "muted"));

            foreach (var item in s.items.OrderBy(i => i.slot == null).ThenByDescending(i => i.value))
            {
                var card = Styled(new VisualElement(), "card", "item-row");
                card.Add(Styled(new Label(item.name), "item-name", "rarity-" + item.rarity));
                var meta = $"{item.rarityName} {item.typeName.ToLowerInvariant()} · +{Format(item.value)} {item.statName.ToLowerInvariant()} · Lv {item.level} of {item.maxLevel}";
                if (item.slot != null) meta += " · equipped";
                card.Add(Styled(new Label(meta), "item-meta", "secondary"));

                var actions = Styled(new VisualElement(), "item-actions");
                var id = item.id;
                actions.Add(Styled(item.slot == null
                    ? new Button(() => _ = Run(async () => Apply((await api.Equip(id)).state))) { text = "Equip" }
                    : new Button(() => _ = Run(async () => Apply((await api.Unequip(id)).state))) { text = "Unequip" }, "btn", "btn-quiet"));

                var upgrade = new Button(() => _ = Run(async () => Apply((await api.UpgradeItem(id)).state)))
                {
                    text = item.upgradeCost == null ? "Maxed" : $"Upgrade · {Format(BigInteger.Parse(item.upgradeCost.amount))} gold",
                };
                upgrade.SetEnabled(item.canAfford);
                actions.Add(Styled(upgrade, "btn"));

                if (item.slot == null)
                    actions.Add(Styled(new Button(() => _ = Run(async () => Apply((await api.SellItem(id)).state)))
                    {
                        text = $"Sell · {Format(BigInteger.Parse(item.sellValue.amount))}",
                    }, "btn", "btn-quiet"));

                card.Add(actions);
                bag.Add(card);
            }
        }
    }
}
