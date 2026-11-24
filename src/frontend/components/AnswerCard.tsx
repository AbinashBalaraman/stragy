import { useState } from 'react';
import { Check, ChevronDown, Clipboard, RefreshCw } from 'lucide-react';
import { Prose } from './Prose';
import { ToolTimeline } from './ToolTimeline';
import { ImageCard } from './ImageCard';
import { parseToolOutput, type ViewMessage } from '../opencode/sessionStore';
import { t } from '../i18n';

type Props = {
  message: ViewMessage;
  sessionId?: string;
  resolvedApprovals: Record<string, 'approved' | 'rejected'>;
  onApprovalResolved: (approvalId: string, decision: 'approved' | 'rejected', followUp: string) => void;
  onSend: (text: string) => void;
  onRegenerate: () => void;
  busy: boolean;
  lang: 'en' | 'ta';
  time: string;
};

/** Derive compact provenance chips from the tools this answer actually used. */
function provenanceOf(message: ViewMessage): string[] {
  const chips = new Set<string>();
  for (const tool of message.tools) {
    const out = parseToolOutput(tool.output);
    if (!out) continue;
    const str = (key: string): string | undefined => {
      const value = out[key];
      return typeof value === 'string' && value.trim() ? value.trim() : undefined;
    };
    const source = str('dataSource') ?? str('source') ?? str('provider');
    if (source && !/unknown|demo/i.test(source)) chips.add(source.replace(/_/g, ' '));
    const asOf = str('asOf') ?? str('lastDate');
    if (asOf) chips.add('as of ' + asOf.slice(0, 10));
    const range = out.evaluationRange;
    if (range && typeof range === 'object') {
      const r = range as Record<string, unknown>;
      if (typeof r.from === 'string' && typeof r.to === 'string') chips.add(`${String(r.from).slice(0, 10)} → ${String(r.to).slice(0, 10)}`);
    }
    const evaluated = out.evaluatedSymbols ?? out.attempted ?? out.evaluated;
    if (typeof evaluated === 'number' && evaluated > 0) chips.add(`${evaluated} symbols evaluated`);
  }
  return [...chips].slice(0, 4);
}

/** Contextual next questions: recognition over recall, kept to two quiet chips. */
function followUpsFor(message: ViewMessage, lang: 'en' | 'ta'): string[] {
  const names = message.tools.map(tool => tool.name).join(' ').toLowerCase();
  if (/scan/.test(names)) return lang === 'ta'
    ? ['முதல் பொருத்தத்தை விளக்கு', 'சிறந்த வேட்பாளரை பின்பரிசோதனை செய்']
    : ['Explain the top match', 'Backtest the best candidate'];
  if (/backtest|optimiz/.test(names)) return lang === 'ta'
    ? ['இந்த முடிவுகளை விளக்கு', 'ஆபத்துக்களை சுருக்கம் காட்டு']
    : ['Explain these metrics', 'Summarise the risks'];
  return lang === 'ta'
    ? ['ஆதார தரவைக் காட்டு', 'அடுத்த படி என்ன?']
    : ['Show the data sources', 'What should I check next?'];
}

/**
 * Answer-first message. The reply reads as bare text with no per-message label
 * (the Gemini/Claude pattern); the clock sits at the foot, actions appear on
 * hover, and the agent's research stays one quiet expandable line away.
 */
export function AnswerCard({ message, sessionId, resolvedApprovals, onApprovalResolved, onSend, onRegenerate, busy, lang, time }: Props) {
  const [copied, setCopied] = useState(false);
  const provenance = provenanceOf(message);
  const followUps = followUpsFor(message, lang);
  const steps = message.tools.length;
  const failed = message.tools.filter(tool => tool.status === 'failed').length;
  // A turn cut off mid-tool has no prose. Showing what ran is honest, but Copy,
  // Regenerate and follow-ups are meaningless without an answer.
  const hasAnswer = message.text.trim().length > 0 || message.imageUris.length > 0;

  const copy = () => {
    void navigator.clipboard?.writeText(message.text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <>
      {message.text && <Prose text={message.text} className={`aprose ${lang === 'ta' ? 'ta-text' : ''}`} lang={lang} testId="assistant-text" />}
      {message.imageUris.map((uri, i) => <ImageCard key={i} uri={uri} />)}

      {!!steps && (
        <details className={`research-details${hasAnswer ? '' : ' solo'}`} data-testid="research-details" open={!hasAnswer || undefined}>
          <summary>
            <ChevronDown size={13} />
            <span>{t(lang, 'researchSteps')} · {steps} {steps === 1 ? 'step' : 'steps'}</span>
            {failed > 0 && <span className="chip failed">{failed} failed</span>}
            <span className="research-hint">{t(lang, 'researchHint')}</span>
          </summary>
          <ToolTimeline tools={message.tools} sessionId={sessionId} resolvedApprovals={resolvedApprovals} onApprovalResolved={onApprovalResolved} />
        </details>
      )}

      <div className="answer-foot">
        {lang === 'ta' && <span className="chip tamil"><span className="cdot" />{t(lang, 'replyInTamil')}</span>}
        {time && <span className="answer-ts" data-testid="answer-time">{time}</span>}
        {provenance.map(chip => <span className="prov-chip" key={chip} data-testid="provenance-chip">{chip}</span>)}
        {hasAnswer && (
          <span className="answer-actions">
            <button type="button" className="mini-btn" onClick={copy} data-testid="copy-answer" aria-label="Copy answer" title="Copy answer">{copied ? <Check size={13} /> : <Clipboard size={13} />}{copied ? 'Copied' : 'Copy'}</button>
            <button type="button" className="mini-btn" onClick={onRegenerate} disabled={busy} data-testid="regenerate-answer" aria-label="Regenerate answer" title="Regenerate answer"><RefreshCw size={13} /> Regenerate</button>
          </span>
        )}
      </div>

      {hasAnswer && !busy && followUps.length > 0 && (
        <div className="followups" data-testid="followups">
          {followUps.map(question => <button key={question} type="button" className="followup" onClick={() => onSend(question)}>{question}</button>)}
        </div>
      )}
    </>
  );
}
