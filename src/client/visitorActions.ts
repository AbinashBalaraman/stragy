import type { VisitorComparisonSelection } from './visitorComparison';
import type { VisitorAnalyticsSelection } from './visitorAnalytics';
import { STRATEGY_TEMPLATES } from '../shared/strategy/templates';
/** Commands understood locally from the current visitor message, never from model output. */
export type VisitorView = 'library' | 'builder' | 'results' | 'scanner';
export type VisitorDownload = 'strategy-json' | 'last-run-json' | 'trades-csv';
export type VisitorAction =
  | {kind:'new-chat'}
  | {kind:'forget-context'}
  | {kind:'restore-chat'}
  | {kind:'navigate'; view:VisitorView; resultTab?:'overview'|'compare'|'robustness'|'costs'|'trades'; section?:'risk'|'indicators'|'entry'|'exit'|'costs'|'import'; hint?:string}
  | {kind:'library'; operation:'load'|'duplicate'|'restore'|'rename'|'delete';name:string;revision?:number;newName?:string}
  | {kind:'save-strategy'; name?:string}
  | {kind:'save-tested';name?:string}
  | {kind:'analytics'; selection: VisitorAnalyticsSelection}
  | {kind:'comparison'; selection:VisitorComparisonSelection}
  | {kind:'download'; file:VisitorDownload}
  | {kind:'compare-recent'}
  | {kind:'apply-draft'}
  | {kind:'load-template'; templateId:string}
  | {kind:'undo'}
  | {kind:'replay'}
  | {kind:'clarify'; message:string};

const exact: Readonly<Record<string, VisitorAction>> = Object.freeze({
  'new chat': {kind:'new-chat'},
  'start a new chat': {kind:'new-chat'},
  'forget context': {kind:'forget-context'},
  'forget this context': {kind:'forget-context'},
  'restore previous chat': {kind:'restore-chat'},
  'restore the previous chat': {kind:'restore-chat'},
  'open my saved strategies': {kind:'navigate',view:'library'},
  'open saved strategies': {kind:'navigate',view:'library'},
  'open builder': {kind:'navigate',view:'builder'},
  'open strategy builder': {kind:'navigate',view:'builder'},
  'open analytics': {kind:'navigate',view:'results'},
  'open my last backtest': {kind:'analytics',selection:{tab:'overview'}},
  'open my latest backtest': {kind:'analytics',selection:{tab:'overview'}},
  'open backtest analytics': {kind:'navigate',view:'results'},
  'open market scanner': {kind:'navigate',view:'scanner'},
  'open the market scanner': {kind:'navigate',view:'scanner'},
  'save my strategy': {kind:'save-strategy'},
  'download my strategy as json': {kind:'download',file:'strategy-json'},
  'download my last run as json': {kind:'download',file:'last-run-json'},
  'export my trades csv': {kind:'download',file:'trades-csv'},
  'download my trades csv': {kind:'download',file:'trades-csv'},
  'export the trades csv': {kind:'download',file:'trades-csv'},
  'download the trades csv': {kind:'download',file:'trades-csv'},
  'compare my last two backtests': {kind:'compare-recent'},
  'apply this draft': {kind:'apply-draft'},
  'apply this draft to the strategy builder': {kind:'apply-draft'},
  'apply this draft to builder': {kind:'apply-draft'},
  'open market watch': {kind:'navigate',view:'scanner'},
  'show market watch': {kind:'navigate',view:'scanner'},
  'open my strategies': {kind:'navigate',view:'library'},
  'open saved strategies and templates': {kind:'navigate',view:'library'},
  'start a new chat and archive this conversation': {kind:'new-chat'},
  'download my last backtest as json': {kind:'download',file:'last-run-json'},
  'export my strategy as json': {kind:'download',file:'strategy-json'},
  'download my last run as csv': {kind:'download',file:'trades-csv'},
  'apply the draft': {kind:'apply-draft'},
  'undo last change': {kind:'undo'},
  'undo last draft change': {kind:'undo'},
});

const hint = (message: string): VisitorAction => ({kind:'clarify',message});
const MAX_MESSAGE = 500, MAX_NAME = 200;
const named = /^save my strategy as\s+(.+)$/i;
const template = /^load template\s+([A-Za-z][A-Za-z0-9_-]{0,119})$/i;
const openRisk = /^open (?:the )?risk (?:tab|section) in (?:strategy )?builder$/i;
const directPrefix = /^(?:new chat\b|start (?:a )?new chat\b|forget (?:this )?context\b|restore (?:the )?previous chat\b|open (?:the )?(?:builder|strategy builder|analytics|backtest analytics|market scanner|my saved strategies|saved strategies|risk)\b|save (?:my strategy|(?:the |my )?last tested strategy)\b|download (?:my (?:strategy|(?:last )?(?:run|backtest))|the trades|results|strategy)\b|compare (?:my )?(?:last|recent)\b|apply (?:this|the|my) draft\b|load template\b|undo (?:the )?(?:last|my last)\b)/i;
const destructive = /^(?:delete|erase|remove|rename|replace|overwrite|purge|archive|clear)\b.{0,70}\b(?:chat(?:s)?|conversation(?:s)?|(?:my |saved )?strateg(?:y|ies)|library|draft|run(?:s)?|backtest(?:s)?|template(?:s)?)\b/i;
const negation = /^(?:don't|don’t|do not|never|not|cancel|stop)\s+/i;
const compound = /;|\b(?:and(?:\s+then)?|then|also|after that)\s+(?:run|save|download|delete|remove|rename|overwrite|replace|apply|undo|forget|restore|open|load|send|upload|share|trade|buy|sell|compare|cancel)\b/i;
const invisible = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

function normalizeName(value: string): string | null {
  const cleaned = value.trim();
  const explicitQuote = /^["“]/.test(cleaned);
  const name = explicitQuote
    ? (/^"([^"]+)"$/.exec(cleaned) ?? /^“([^”]+)”$/.exec(cleaned))?.[1].trim() : cleaned;
  if (!name || name.length > MAX_NAME || invisible.test(name) || compound.test(name)
    || (!explicitQuote && /\b(?:if|unless|when|provided|after|before|except)\b/i.test(name))
    || /[<>]/.test(name) || /^[/\\]/.test(name) || /^\b(?:delete|undo|cancel|remove|overwrite|replace)\b/i.test(name)) return null;
  return name;
}

/** Intentionally narrow local grammar. Questions, multiple actions and unsupported changes never execute. */
export function parseVisitorAction(text: string): VisitorAction | null {
  if (typeof text !== 'string') return null;
  const raw = text.trim().replace(/^please\s+/i, '');
  if (!raw) return null;
  const related = directPrefix.test(raw.slice(0,MAX_MESSAGE)) || destructive.test(raw.slice(0,MAX_MESSAGE));
  if (text.length > MAX_MESSAGE || invisible.test(text)) {
    return related ? hint('Send one short local action on a single line. Nothing changed.') : null;
  }
  const no = negation.exec(raw);
  if (no && (directPrefix.test(raw.slice(no[0].length)) || destructive.test(raw.slice(no[0].length)))) {
    return hint('No action taken. Send one direct request when you want to make a change.');
  }
  // Only an exact name or a quoted, unique local copy may be operated on.
  const short = raw.replace(/[!.]+$/, '').trimEnd();
  if (!invisible.test(text) && !compound.test(raw) && text.length <= MAX_MESSAGE) {
    const section = /^open (?:the )?(indicators|entry|exit|costs|import)(?: tab| section)? in (?:strategy )?builder$/i.exec(short);
    if (section) return {kind:'navigate',view:'builder',section:section[1].toLowerCase() as 'entry'|'exit'|'indicators'|'costs'|'import'};
    if (/^(?:open (?:the )?(?:file |strategy )?import(?:er)?|import (?:a |my )?strategy(?: (?:from )?(?:json|a file))?)$/i.test(short)) {
      return {kind:'navigate',view:'builder',section:'import',hint:'Choose your own local JSON file in Builder. Review the preview before confirming. No file was read by chat.'};
    }
    const tab = /^open (?:the )?(trade log|costs|robustness|comparison matrix)(?: in analytics)?$/i.exec(short);
    if (tab) return {kind:'navigate',view:'results',resultTab:({'trade log':'trades','costs':'costs','robustness':'robustness','comparison matrix':'compare'} as const)[tab[1].toLowerCase() as 'trade log'|'costs'|'robustness'|'comparison matrix']};
    const saved = /^(load|duplicate|restore|rename) (?:my )?saved strategy ["“]([^"“”]{1,80})["”](?: revision ([1-9][0-9]?))?(?: to ["“]([^"“”]{1,80})["”])?$/i.exec(short);
    if (saved) {
      const op = saved[1].toLowerCase() as 'load'|'duplicate'|'restore'|'rename';
      if ((op === 'rename') !== !!saved[4] || saved[3] && !['load','duplicate'].includes(op)
        || !normalizeName(saved[2]) || saved[4] && !normalizeName(saved[4])) return hint('Specify one unambiguous saved copy. Nothing changed.');
      return {kind:'library',operation:op,name:saved[2],revision:saved[3] ? Number(saved[3]) : undefined,newName:saved[4]};
    }
    const full = /^load (?:the )?(.+) template (?:in|into) (?:the )?(?:strategy )?builder$/i.exec(short);
    if (full) {
      const match = STRATEGY_TEMPLATES.find(t => t.name.toLowerCase() === full[1].toLowerCase());
      return match ? {kind:'load-template',templateId:match.id} : hint('Use one exact template name from My Strategies. Nothing changed.');
    }
  }
  if (/^(?:(?:do not|don’t|don't|never) )?(?:load|duplicate|restore|rename) (?:my )?saved strategy\b/i.test(raw)) {
    return hint('Specify the saved name in quotes, for example: load saved strategy “Sandstone” revision 1. Nothing changed.');
  }
  if (destructive.test(raw)) {
    return hint('That browser-data action is not available by chat command. Open the relevant view and review it there. Nothing changed.');
  }
  if (related && (/[?]$/.test(raw) || compound.test(raw))) {
    return hint('Send one exact action without a question, condition or second instruction. Nothing changed.');
  }

  const phrase = raw.replace(/[!.]+$/, '').trimEnd();
  const key = phrase.toLowerCase();
  if (Object.hasOwn(exact, key)) return {...exact[key]};
  if (openRisk.test(phrase)) {
    return {
      kind:'navigate',view:'builder',section:'risk',
      hint:'Builder has a Risk and sizing section, not a separate Risk tab. Use the Risk jump in Builder if it is not focused.',
    };
  }
  const tested = /^save (?:the |my )?last tested strategy(?: as (.+))?$/i.exec(phrase);
  if (tested) {
    if (!tested[1]) return {kind:'save-tested'};
    const name=normalizeName(tested[1]);
    return name ? {kind:'save-tested',name} : hint('Give a clear name for a new copy of the last tested strategy. Nothing changed.');
  }
  const saveAs = named.exec(phrase);
  if (saveAs) {
    const name = normalizeName(saveAs[1]);
    return name ? {kind:'save-strategy',name}
      : hint('Give one clear name for a new saved copy, for example “save my strategy as Sandstone”. No existing copy will be renamed.');
  }
  const load = template.exec(phrase);
  if (load) return {kind:'load-template',templateId:load[1].toLowerCase()};
  if (!related) return null;

  if (/^load template\b/i.test(phrase)) return hint('Use “load template” followed by one exact template ID. Nothing was loaded.');
  if (/^save my strategy\b/i.test(phrase)) return hint('Use “save my strategy” or “save my strategy as Sandstone” for a new saved copy.');
  if (/^download\b/i.test(phrase)) return hint('Choose one local download: strategy JSON, last run JSON or trades CSV.');
  if (/^compare\b/i.test(phrase)) return hint('Say “compare my last two backtests”, or select the completed runs in Analytics.');
  if (/^open\b/i.test(phrase)) return hint('Choose a view: Builder, Analytics, Market Scanner or My Saved Strategies. Use Builder’s section jumps for individual editor sections.');
  if (/^apply\b/i.test(phrase)) return hint('Review the current draft, then say “apply the draft” to apply it. Nothing changed.');
  return hint('Use one exact local action without a condition or extra instruction. Nothing changed.');
}

type DownloadCallback = () => boolean | void | Promise<boolean | void>;
export type VisitorDownloadCallbacks = Partial<Record<VisitorDownload, DownloadCallback>>;
export type VisitorDownloadResult = {status:'started'|'unavailable'|'failed'};

/** Invoke the existing exporter exactly once. A started download is not a completed file transfer. */
export async function runVisitorDownload(file: VisitorDownload, callbacks: VisitorDownloadCallbacks): Promise<VisitorDownloadResult> {
  if (!['strategy-json','last-run-json','trades-csv'].includes(file) || !Object.hasOwn(callbacks,file) || typeof callbacks[file] !== 'function') {
    return {status:'unavailable'};
  }
  try {
    return {status:await callbacks[file]() === false ? 'unavailable' : 'started'};
  } catch {
    return {status:'failed'};
  }
}
