import { Glyph } from "../BridgeIcons";
import { useId, useState } from "react";
import { CodexEquipmentSection } from "@/features/autochess/components/codex/CodexEquipmentSection";
import { CodexItemsSection } from "@/features/autochess/components/codex/CodexItemsSection";
import { CodexMechanicsSection } from "@/features/autochess/components/codex/CodexMechanicsSection";
import { CodexTraitsSection } from "@/features/autochess/components/codex/CodexTraitsSection";
import { CodexUnitsSection } from "@/features/autochess/components/codex/CodexUnitsSection";
import { EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { TRAIT_DEFINITIONS } from "@/features/autochess/data/traits";
import { UNIT_DEFINITIONS } from "@/features/autochess/data/units";
import type { FriendDisplayStrategy, TraitId } from "@/features/autochess/engine/types";
import {
  CODEX_SECTION_LABELS,
  CODEX_SECTION_ORDER,
  type CodexSection,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexPanelProps {
  section: CodexSection;
  onChangeSection: (section: CodexSection) => void;
  friendDisplayStrategy: FriendDisplayStrategy;
}

const SECTION_COUNTS: Readonly<Partial<Record<CodexSection, number>>> = {
  units: UNIT_DEFINITIONS.length,
  traits: TRAIT_DEFINITIONS.length,
  equipment: EQUIPMENT_DEFINITIONS.length,
  items: ROGUE_ITEM_DEFINITIONS.length,
};

export function CodexPanel({ section, onChangeSection, friendDisplayStrategy }: CodexPanelProps) {
  const panelId = useId();
  const [focusedUnitId, setFocusedUnitId] = useState<string | null>(null);
  const [focusedTraitId, setFocusedTraitId] = useState<TraitId | null>(null);
  const [focusedEquipmentId, setFocusedEquipmentId] = useState<string | null>(null);
  const [focusedItemId, setFocusedItemId] = useState<string | null>(null);

  const navigateToUnit = (unitId: string) => {
    setFocusedUnitId(unitId);
    onChangeSection("units");
  };

  const navigateToTrait = (traitId: TraitId) => {
    setFocusedTraitId(traitId);
    onChangeSection("traits");
  };

  const navigateToEquipment = (equipmentId: string) => {
    setFocusedEquipmentId(equipmentId);
    onChangeSection("equipment");
  };

  const navigateToItem = (itemId: string) => {
    setFocusedItemId(itemId);
    onChangeSection("items");
  };

  const handleManualTabChange = (nextSection: CodexSection) => {
    setFocusedUnitId(null);
    setFocusedTraitId(null);
    setFocusedEquipmentId(null);
    setFocusedItemId(null);
    onChangeSection(nextSection);
  };

  return (
    <div className={styles.codexShell}>
      <div className={styles.codexHeader}>
        <div className={styles.codexNavGroup} role="tablist" aria-label="图鉴分类">
          {CODEX_SECTION_ORDER.map((key) => {
            const active = section === key;
            const count = SECTION_COUNTS[key];
            return (
              <button
                key={key}
                type="button"
                role="tab"
                id={`${panelId}-${key}`}
                tabIndex={active ? 0 : -1}
                aria-controls={panelId}
                aria-selected={active}
                className={`${styles.codexNavBtn} ${active ? styles.codexNavBtnActive : ""}`}
                onClick={() => handleManualTabChange(key)}
                onKeyDown={(event) => {
                  const index = CODEX_SECTION_ORDER.indexOf(key);
                  const length = CODEX_SECTION_ORDER.length;
                  const next = {
                    ArrowLeft: (index + length - 1) % length,
                    ArrowRight: (index + 1) % length,
                    Home: 0,
                    End: length - 1,
                  }[event.key];
                  if (next === undefined) return;
                  event.preventDefault();
                  const id = CODEX_SECTION_ORDER[next];
                  handleManualTabChange(id);
                  document.getElementById(`${panelId}-${id}`)?.focus();
                }}
              >
                <Glyph id={key} size={19} />
                <span>{CODEX_SECTION_LABELS[key]}</span>
                {count !== undefined && <span className={styles.codexNavCount}>{count}</span>}
              </button>
            );
          })}
        </div>

        <div className={styles.codexOverviewStats}>
          <span>舰桥资料库</span>
          <span> / </span>
          <span>{CODEX_SECTION_LABELS[section]}</span>
        </div>
      </div>

      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${section}`}>
        {section === "units" && (
          <CodexUnitsSection
            friendDisplayStrategy={friendDisplayStrategy}
            focusedUnitId={focusedUnitId}
            onNavigateToTrait={navigateToTrait}
            onNavigateToEquipment={navigateToEquipment}
          />
        )}

        {section === "traits" && (
          <CodexTraitsSection
            friendDisplayStrategy={friendDisplayStrategy}
            focusedTraitId={focusedTraitId}
            onNavigateToUnit={navigateToUnit}
            onNavigateToEquipment={navigateToEquipment}
            onNavigateToItem={navigateToItem}
          />
        )}

        {section === "equipment" && (
          <CodexEquipmentSection
            focusedEquipmentId={focusedEquipmentId}
            onNavigateToUnit={navigateToUnit}
            onNavigateToTrait={navigateToTrait}
          />
        )}

        {section === "items" && (
          <CodexItemsSection
            focusedItemId={focusedItemId}
            onNavigateToTrait={navigateToTrait}
            onNavigateToEquipment={navigateToEquipment}
          />
        )}

        {section === "mechanics" && (
          <CodexMechanicsSection
            friendDisplayStrategy={friendDisplayStrategy}
            onNavigateToUnit={navigateToUnit}
          />
        )}
      </div>
    </div>
  );
}
