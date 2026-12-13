import React, {useRef, useState} from 'react';
import {BookMarked, BookmarkPlus, Search, Trash2, X} from 'lucide-react';
import {changePinned, readPinned, MAX_PINNED, type PinAction, type PinnedChat} from '../../client/pinnedResearch';
import type {Conversation} from '../../client/researchMemory';

export function PinnedResearch({conversation,onRestore,busy}:{
  conversation:Conversation; onRestore:(chat:Conversation)=>void; busy:boolean;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [items,setItems] = useState<PinnedChat[]>([]);
  const [query,setQuery] = useState(''), [name,setName] = useState('');
  const [notice,setNotice] = useState(''), [problem,setProblem] = useState('');
  const [pending,setPending] = useState(false), [removing,setRemoving] = useState('');
  const open = () => {
    setNotice(''); setProblem(''); setQuery(''); setRemoving('');
    setName(conversation.messages.find(x=>x.sender==='user')?.text.trim().replace(/\s+/g,' ').slice(0,60) ?? '');
    try { setItems(readPinned(localStorage)); }
    catch { setItems([]); setProblem('Saved chats are not readable in this browser. Nothing changed.'); }
    panel.current?.showModal();
  };
  const commit = async(action:PinAction) => {
    if (pending || busy) return;
    setPending(true); setProblem(''); setNotice('');
    try {
      setItems(await changePinned(localStorage,action));
      setRemoving(''); setQuery('');
      setNotice(action.kind==='save' ? 'Saved a separate copy in this browser.' : 'Saved copy removed. Your current chat is unchanged.');
    } catch(e) {
      setProblem(e instanceof Error && e.name==='Error' ? e.message : 'Storage unavailable or full. No changes were saved.');
    } finally { setPending(false); }
  };
  const resume = (id:string) => {
    if (busy || pending) return;
    try {
      const pin = readPinned(localStorage).find(x=>x.id===id);
      if (!pin) throw new Error('Removed');
      panel.current?.close();
      onRestore({messages:pin.chat.messages, context:pin.chat.context});
    } catch { setProblem('That saved copy is unavailable. Reopen Saved chats to refresh.'); }
  };
  const q = query.trim().toLowerCase();
  const filtered = items.filter(i=>!q||i.name.toLowerCase().includes(q)||i.chat.messages.some(m=>m.text.toLowerCase().includes(q)));
  return <>
    <button type="button" onClick={open} className="chat-action" aria-label="Saved chats" aria-haspopup="dialog">
      <BookMarked size={16} aria-hidden/><span>Saved chats</span>
    </button>
    <dialog className="pin-dialog" ref={panel} aria-labelledby="pin-title" onKeyDown={e=>e.stopPropagation()}>
      <header><h2 id="pin-title">Saved chats</h2><button type="button" aria-label="Close saved chats" onClick={()=>panel.current?.close()}><X size={18}/></button></header>
      <p>These copies stay in this browser. Each keeps up to 40 messages and confirmed screen rules. Images, active tools, private access and approvals don’t carry over.</p>
      {!!conversation.messages.length && <div className="pin-save">
        <label>Saved chat name<input aria-label="Saved chat name" maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
        <button type="button" disabled={busy||pending||!name.trim()} onClick={()=>void commit({kind:'save',name,conversation})}><BookmarkPlus size={16} aria-hidden/> Save copy</button>
      </div>}
      <div className="pin-find"><Search size={17} aria-hidden/><input type="search" aria-label="Search saved chats" placeholder="Search titles or messages" value={query} onChange={e=>setQuery(e.target.value)} /><small>{items.length}/{MAX_PINNED}</small></div>
      {notice && <p role="status">{notice}</p>}
      {problem && <p role="alert">{problem}</p>}
      {!problem && !filtered.length && <p>{q?'No matching conversations.':'Save a conversation here to pick it up later.'}</p>}
      {!!filtered.length && <p>Open a copy to switch chats. A nonempty current chat replaces “previous chat”. Saved copies are independent.</p>}
      {filtered.map(i=><div className="pin-row" key={i.id}>
        <button type="button" className="pin-open" disabled={pending||busy} onClick={()=>resume(i.id)}>
          <span className="sr-only">Open saved chat </span><strong>{i.name}</strong>
          <small>{new Date(i.savedAt).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'})} · {i.chat.messages.length} messages{i.chat.context?' · '+(i.chat.context.mode==='demo'?'Demo':'Observed')+' screen: '+(i.chat.context.focus?.ticker??'Nifty 50'):''}</small>
        </button>
        {removing!==i.id ? <button type="button" disabled={pending||busy} aria-label={'Remove saved chat '+i.name} onClick={()=>setRemoving(i.id)}><Trash2 size={16}/></button>
          : <div className="pin-confirm"><button type="button" onClick={()=>setRemoving('')}>Cancel</button><button type="button" disabled={pending||busy} onClick={()=>void commit({kind:'delete',id:i.id})}>Delete copy</button></div>}
      </div>)}
    </dialog>
  </>;
}
