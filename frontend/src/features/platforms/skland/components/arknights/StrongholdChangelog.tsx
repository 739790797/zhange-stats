import { useId, useState } from "react";
import { strongholdChangelogEntries } from "./strongholdChangelogEntries";
import styles from "./StrongholdChangelog.module.css";

export function StrongholdChangelog() {
  const detailId = useId();
  const titleId = useId();
  const [entry, setEntry] = useState(strongholdChangelogEntries[0]);

  return (
    <section className={styles.changelog} aria-label="更新日志">
      <ul className={styles.entries} aria-label="日志日期">
        {strongholdChangelogEntries.map((item) => (
          <li key={item.noticeId}>
            <button
              type="button"
              aria-pressed={item.noticeId === entry.noticeId}
              aria-controls={detailId}
              onClick={() => setEntry(item)}
            >
              <span>{item.title}</span>
              <time dateTime={item.date}>{item.date}</time>
            </button>
          </li>
        ))}
      </ul>
      <article className={styles.detail} id={detailId} aria-labelledby={titleId}>
        <header className={styles.detailHeader}>
          <div className={styles.heading}>
            <time dateTime={entry.date}>{entry.date}</time>
            <h3 id={titleId}>{entry.title}</h3>
          </div>
          <a
            href={`https://ak.hypergryph.com/news/${entry.noticeId}`}
            target="_blank"
            rel="noreferrer"
          >
            官方公告 <span aria-hidden="true">↗</span>
          </a>
        </header>
        <p className={styles.source}>
          根据《明日方舟》官网公告整理
          {entry.maintenance ? (
            <>
              {" · 公告所列维护时间 "}
              <span className={styles.maintenance}>{entry.maintenance}（北京时间）</span>
            </>
          ) : null}
        </p>
        {entry.sections.map((section) => (
          <div className={styles.group} key={section.title}>
            <h4>{section.title}</h4>
            <dl>
              {section.changes.map(([subject, description]) => (
                <div className={styles.change} key={subject}>
                  <dt>{subject}</dt>
                  <dd>{description}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </article>
    </section>
  );
}
