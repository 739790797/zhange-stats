import { CheckOutlined, StarFilled, UserOutlined } from "@ant-design/icons";
import { useContext, type ReactNode } from "react";
import { eliteIconSrc, gameImageSrc, portraitSources, professionIconSrc } from "./assets";
import { PROFESSION_CLASS_FILE } from "./constants";
import { progressFor, type OperatorProgress, type ReleaseOperator } from "./operatorListModel";
import { EffectPopup } from "./StrongholdEffectPopup";
import styles from "./ArknightsOperatorAvatar.module.css";
import { ArknightsPortraitOwnership } from "./useArknightsOperatorRole";
import { useImageFallback } from "./useImageFallback";

export function ArknightsOperatorAvatar({
  operator,
  compact,
}: {
  operator: ReleaseOperator;
  compact?: boolean;
}) {
  const { uid, owned } = useContext(ArknightsPortraitOwnership);
  const progress = progressFor(operator, owned);
  const {
    avatar_url: avatar,
    name,
    profession,
    profession_label: professionLabel,
    rarity,
  } = operator;
  const faceImage = useImageFallback([avatar, gameImageSrc("avatar", operator.char_id)]);
  const professionIcon =
    profession && Object.prototype.hasOwnProperty.call(PROFESSION_CLASS_FILE, profession)
      ? professionIconSrc(profession)
      : null;
  const face = (
    <>
      {faceImage.src ? (
        <img
          key={faceImage.src}
          className={styles.avatar}
          src={faceImage.src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={faceImage.onError}
        />
      ) : (
        <UserOutlined aria-hidden="true" />
      )}
      {professionIcon && (
        <img className={styles.profession} src={professionIcon} alt={professionLabel ?? ""} />
      )}
      {!compact && rarity != null && (
        <span className={styles.rarity} role="img" aria-label={`${rarity}星`}>
          {Array.from({ length: rarity }, (_, index) => (
            <StarFilled key={index} aria-hidden="true" />
          ))}
        </span>
      )}
      {progress && (
        <span className={styles.owned} aria-hidden="true">
          <CheckOutlined />
        </span>
      )}
    </>
  );
  const className = `${styles.portrait}${compact ? ` ${styles.compactPortrait}` : ""}`;
  return progress ? (
    <EffectPopup
      key={uid ?? undefined}
      className={className}
      anchoredPanel={styles.progressPopup}
      label={`${name}，已获得，查看练度`}
      content={<OperatorProgressPanel operator={operator} progress={progress} />}
    >
      {face}
    </EffectPopup>
  ) : (
    <div className={className}>{face}</div>
  );
}

function Artwork({ operator, phase }: { operator: ReleaseOperator; phase?: number | null }) {
  const portraits = portraitSources(operator.char_id, phase);
  const { src, onError } = useImageFallback([
    ...portraits,
    operator.avatar_url,
    gameImageSrc("avatar", operator.char_id),
  ]);
  return (
    <div className={styles.artwork} aria-hidden="true">
      {src ? (
        <img
          key={src}
          className={portraits.includes(src) ? undefined : styles.artworkFallback}
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          onError={onError}
        />
      ) : (
        <UserOutlined className={styles.artworkFallback} />
      )}
    </div>
  );
}

function ProgressMetric({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const SPECIALIZATION = ["", "I", "II", "III"];

function SkillIcon({ icon, id, index }: { icon?: string; id: string; index: number }) {
  const { src, onError } = useImageFallback([icon, gameImageSrc("skill", id)]);
  return (
    <span className={styles.skillIcon} aria-hidden="true">
      {src ? (
        <img key={src} src={src} alt="" referrerPolicy="no-referrer" onError={onError} />
      ) : (
        index + 1
      )}
    </span>
  );
}

function OperatorProgressPanel({
  operator,
  progress,
}: {
  operator: ReleaseOperator;
  progress: OperatorProgress;
}) {
  const phase = progress.evolve_phase;
  const maxLevel = phase != null ? operator.reference?.max_levels?.[phase] : null;
  const skills = progress.skills;
  const modules = progress.equips?.filter(
    (equip) => !equip.locked && !equip.equip_id.startsWith("uniequip_001_"),
  );
  return (
    <article className={styles.progress} aria-label={`${operator.name}的干员练度`}>
      <div className={styles.identity}>
        <Artwork operator={operator} phase={phase} />
        <div className={styles.namePlate}>
          {operator.reference?.appellation && <small>{operator.reference.appellation}</small>}
          <strong>{operator.name}</strong>
          {operator.profession_label && <span>{operator.profession_label}</span>}
        </div>
      </div>
      <div className={styles.details}>
        <dl className={styles.levelBlock}>
          <div className={styles.levelRing}>
            <dt>LV</dt>
            <dd>{progress.level ?? "—"}</dd>
          </div>
          {maxLevel != null && (
            <div className={styles.levelCap}>
              <dt>等级上限</dt>
              <dd>{maxLevel}</dd>
            </div>
          )}
        </dl>
        <dl className={styles.metrics}>
          <ProgressMetric label="精英化">
            {phase == null ? (
              "—"
            ) : (
              <>
                <img src={eliteIconSrc(phase)} alt="" />
                {phase === 0 ? "未精英化" : `精英 ${phase}`}
              </>
            )}
          </ProgressMetric>
          <ProgressMetric label="潜能">
            {progress.potential_rank == null ? "—" : progress.potential_rank + 1}
          </ProgressMetric>
          <ProgressMetric label="信赖">
            {progress.favor_percent == null ? "—" : `${progress.favor_percent}%`}
          </ProgressMetric>
        </dl>
        <div className={styles.detailBlock}>
          <div className={styles.detailLabel}>
            <b>技能</b>
            <span>等级 {progress.main_skill_lvl ?? "—"}</span>
          </div>
          {skills?.length ? (
            <ul className={styles.skills}>
              {skills.map((skill, index) => {
                const name =
                  operator.reference?.skill_names?.[skill.skill_id] ?? `技能 ${index + 1}`;
                const specialization = SPECIALIZATION[skill.specialize_level];
                return (
                  <li key={`${skill.skill_id}-${index}`}>
                    <SkillIcon
                      icon={operator.reference?.skill_icon_urls?.[skill.skill_id]}
                      id={skill.skill_id}
                      index={index}
                    />
                    <span>{name}</span>
                    {specialization && (
                      <b className={styles.specialization}>专精 {specialization}</b>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <span className={styles.unknown}>{skills ? "无技能记录" : "—"}</span>
          )}
        </div>
        <div className={styles.detailBlock}>
          <div className={styles.detailLabel}>
            <b>模组</b>
          </div>
          {modules?.length ? (
            <ul className={styles.modules}>
              {modules.map((equip) => (
                <li key={equip.equip_id}>
                  <span>{equip.name || equip.equip_id}</span>
                  <b>Lv.{equip.level}</b>
                </li>
              ))}
            </ul>
          ) : (
            <span className={styles.unknown}>{modules ? "未解锁" : "—"}</span>
          )}
        </div>
      </div>
    </article>
  );
}
