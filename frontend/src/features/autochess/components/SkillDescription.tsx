import { Fragment } from "react";
import { buildSkillTextParts } from "@/features/autochess/engine/skillScaling";
import type { UnitSkillSpec, UnitStar } from "@/features/autochess/engine/types";
import { RichStatText } from "./RichStatText";
import s from "./SkillDescription.module.css";

export interface SkillDescriptionProps {
  skill: UnitSkillSpec;
  /** Current star tier (1 | 2 | 3) to highlight while dimming other star tiers, or null to dim none. */
  activeStar?: UnitStar | null;
  className?: string;
}

export function SkillDescription({ skill, activeStar = null, className }: SkillDescriptionProps) {
  const parts = buildSkillTextParts(skill);
  return (
    <span className={[s.skillText, className].filter(Boolean).join(" ")}>
      {parts.map((part, partIdx) => {
        if (part.kind === "text") {
          return <RichStatText key={`t-${partIdx}`} text={part.text} />;
        }
        return (
          <span key={`s-${partIdx}`} className={s.tierGroup}>
            {part.values.map((value, valIdx) => {
              const tierStar = (valIdx + 1) as UnitStar;
              const isActive = activeStar === null || activeStar === tierStar;
              return (
                <Fragment key={`v-${valIdx}`}>
                  {valIdx > 0 && <span className={s.sep}>/</span>}
                  <span
                    data-star={tierStar}
                    data-star-active={
                      activeStar !== null && activeStar === tierStar ? "true" : "false"
                    }
                    className={
                      activeStar === null ? s.activeTier : isActive ? s.activeTier : s.dimTier
                    }
                  >
                    {value}
                  </span>
                </Fragment>
              );
            })}
          </span>
        );
      })}
    </span>
  );
}
