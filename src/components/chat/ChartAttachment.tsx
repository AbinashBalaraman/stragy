import React, {useEffect, useRef, useState} from 'react';
import {FileImage, LoaderCircle, X} from 'lucide-react';
import {ChartImageError, decodeChartImage} from '../../client/chartImage';

export type SubmittedChart = {file: File; id: number; prompt?: string; mode: 'demo' | 'real'; archiveOnly: boolean};
type Preview = {file: File; width: number; height: number; thumbnail: HTMLCanvasElement};

/**
 * A queued chart never enters the text/AI or storage paths. Preflight the real
 * bytes (not the filename), keep a small local preview, release the bitmap and
 * discard stale reads if the user removes, replaces or leaves this chart.
 */
export function useChartAttachment(enabled: boolean, mode: string) {
  const [preview, setPreview] = useState<Preview>();
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const selection = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  function clear() {
    ++selection.current;
    setReading(false);
    setPreview(undefined);
    setProblem('');
    setDragging(false);
  }
  useEffect(() => {
    clear();
    return () => { ++selection.current; };
  }, [mode, enabled]);

  async function attach(files: File[]) {
    clear();
    if (!enabled) return;
    if (files.length !== 1) {
      setProblem('Attach one chart at a time. Choose a still PNG or JPEG up to 5 MiB.');
      return;
    }
    const ticket = selection.current;
    setReading(true);
    let bitmap: ImageBitmap | undefined;
    try {
      const file = files[0];
      bitmap = await decodeChartImage(file);
      if (ticket !== selection.current) return;
      const thumbnail = document.createElement('canvas');
      const scale = Math.min(1, 216 / bitmap.width, 136 / bitmap.height);
      thumbnail.width = Math.max(1, Math.round(bitmap.width * scale));
      thumbnail.height = Math.max(1, Math.round(bitmap.height * scale));
      const paint = thumbnail.getContext('2d');
      if (!paint) throw new Error();
      paint.drawImage(bitmap, 0, 0, thumbnail.width, thumbnail.height);
      setPreview({file, thumbnail, width: bitmap.width, height: bitmap.height});
    } catch (error) {
      if (ticket === selection.current) setProblem(error instanceof ChartImageError ? error.message : 'Could not preview this chart. Try a different PNG or JPEG.');
    } finally {
      bitmap?.close();
      if (ticket === selection.current) setReading(false);
    }
  }
  const hasFiles = (transfer: DataTransfer) => Array.from(transfer.types).includes('Files');
  function onPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const transfer = event.clipboardData;
    const files = Array.from(transfer.files);
    if (!files.length) {
      for (const item of Array.from(transfer.items)) {
        const file = item.kind === 'file' && item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return;
    event.preventDefault();
    void attach(files);
  }
  const dropZone: React.HTMLAttributes<HTMLElement> = {
    onDragOver(event) {
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
      setDragging(enabled);
    },
    onDragLeave(event) {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      setDragging(false);
    },
    onDrop(event) {
      setDragging(false);
      if (!hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      void attach(Array.from(event.dataTransfer.files));
    },
  };
  return {
    preview, reading, problem, clear, dragging, onPaste, dropZone,
    choose: () => input.current?.click(),
    picker: <input ref={input} type="file" hidden accept="image/png,image/jpeg"
      aria-label="Attach chart image" disabled={!enabled}
      onChange={event => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (files.length) void attach(files);
      }}/>,
  };
}

export function AttachmentPreview({preview, reading, problem, clear}: ReturnType<typeof useChartAttachment>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!preview || !canvas.current) return;
    const source = preview.thumbnail;
    const target = canvas.current;
    target.width = source.width;
    target.height = source.height;
    target.getContext('2d')?.drawImage(source, 0, 0);
  }, [preview]);
  if (!preview && !reading && !problem) return null;
  return <div className="chat-attachment" data-problem={!!problem}>
    {preview ? <canvas ref={canvas} aria-label="Attached chart preview" />
      : reading ? <LoaderCircle className="chat-spinner" size={20} aria-hidden="true"/> : <FileImage size={20} aria-hidden="true"/>}
    <div role={problem ? 'alert' : 'status'}>
      {preview ? <>
        <strong>Chart attached <span>{preview.width} × {preview.height}</span></strong>
        <p>Send to review the pattern. The image stays in this tab.</p>
      </> : problem || 'Checking the chart in this tab…'}
    </div>
    <button type="button" onClick={clear} aria-label={problem ? 'Dismiss attachment error' : 'Remove chart'}><X size={16} aria-hidden="true"/></button>
  </div>;
}
