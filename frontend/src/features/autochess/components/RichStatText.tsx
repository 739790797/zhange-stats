import { Fragment } from "react";
import { tokenizeRichStatText } from "../model/richStatTokens";
import s from "./Bridge.module.css";
import { Glyph } from "./Glyph";

export function RichStatText({ text, className }: { text: string; className?: string }) {
  const tokens = tokenizeRichStatText(text);
  return (
    <span className={className}>
      {tokens.map((tok, idx) =>
        tok.kind === "text" ? (
          <Fragment key={`tx-${idx}`}>{tok.text}</Fragment>
        ) : (
          <span
            key={`st-${idx}`}
            className={s.richStatToken}
            data-stat-glyph={tok.glyph}
            style={{ color: tok.color }}
          >
            {tok.prefix ? <span className={s.richStatVal}>{tok.prefix}</span> : null}
            <span className={s.richStatUnit}>
              <Glyph id={tok.glyph} color={tok.color} size="0.95em" />
              {tok.term}
            </span>
          </span>
        ),
      )}
    </span>
  );
}
