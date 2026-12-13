/** Client-only: no paths, file names, network/storage or executable image formats. */
export const MAX_CHART_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CHART_IMAGE_DIMENSION = 4096;
export const MAX_CHART_IMAGE_PIXELS = 12_000_000;

type ImageErrorCode = 'IMAGE_SIZE' | 'IMAGE_FORMAT' | 'IMAGE_DIMENSIONS' | 'IMAGE_ANIMATED' | 'IMAGE_INVALID' | 'IMAGE_DECODE';
export class ChartImageError extends Error {
  constructor(readonly code: ImageErrorCode, message: string) {
    super(message);
    this.name = 'ChartImageError';
  }
}
function need(value: unknown, code: ImageErrorCode, message: string): asserts value {
  if (!value) throw new ChartImageError(code,message);
}
const valid = (value: unknown) => need(value,'IMAGE_INVALID','The chart image is incomplete or malformed.');
const limits = (width: number, height: number) => need(width>0 && height>0 &&
  width<=MAX_CHART_IMAGE_DIMENSION && height<=MAX_CHART_IMAGE_DIMENSION && width*height<=MAX_CHART_IMAGE_PIXELS,
  'IMAGE_DIMENSIONS','Use an image no larger than 4,096 pixels per side and 12 megapixels.');

interface InspectedImage {
  type: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  orientation: number;
  // Only pixel image chunks, not user-provided full metadata or original file.
  parts: Uint8Array[];
}
const has = (bytes: Uint8Array, prefix: readonly number[], from=0): boolean =>
  prefix.every((value,index)=>bytes[from+index]===value);
const pngMagic = [137,80,78,71,13,10,26,10];
const exifMagic = [69,120,105,102,0,0];
const multiPictureMagic = [77,80,70,0];

/** Read one IFD0 orientation only. Do not follow secondary metadata offsets. */
function exifOrientation(bytes: Uint8Array): number {
  valid(bytes.length>=14 && bytes.length<=128*1024);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const little=has(bytes,[73,73]);
  valid(little || has(bytes,[77,77]));
  valid(view.getUint16(2,little)===42);
  const ifd=view.getUint32(4,little);
  valid(ifd>=8 && ifd+6<=bytes.length);
  const count=view.getUint16(ifd,little);
  valid(count<=512 && ifd+2+count*12+4<=bytes.length);
  let found=0;
  for (let i=0;i<count;i++) {
    const offset=ifd+2+i*12;
    if (view.getUint16(offset,little)!==0x0112) continue;
    valid(!found && view.getUint16(offset+2,little)===3 && view.getUint32(offset+4,little)===1);
    found=view.getUint16(offset+8,little);
    valid(found>=1 && found<=8);
  }
  return found || 1;
}

const crcTable = Array.from({length:256},(_,start)=>{
  let c=start;
  for(let i=0;i<8;i++) c=(c>>>1)^((c&1)?0xedb88320:0);
  return c>>>0;
});
function rangeCrc(bytes: Uint8Array, from: number, to: number) {
  let c=0xffffffff;
  for (let i=from;i<to;i++) c=(c>>>8)^crcTable[(c^bytes[i])&255];
  return (c^0xffffffff)>>>0;
}

function png(bytes: Uint8Array): InspectedImage {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const parts=[bytes.subarray(0,8)];
  let at=8, chunks=0, width=0, height=0, color=0, depth=0, pixels=0, palette=0, transparent=false;
  let imageStarted=false, imageEnded=false, hasExif=false, orientation=1;
  while (at+12<=bytes.length) {
    valid(++chunks<=4096);
    const size=view.getUint32(at);
    const end=at+12+size;
    valid(end<=bytes.length);
    const name=String.fromCharCode(...bytes.subarray(at+4,at+8));
    valid(/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(name));
    const data=at+8;
    need(!['acTL','fcTL','fdAT'].includes(name),'IMAGE_ANIMATED','Animated images are not supported. Upload a still PNG or JPEG.');
    if (at===8) valid(name==='IHDR');
    if (name==='IHDR') {
      valid(at===8 && size===13);
      width=view.getUint32(data);
      height=view.getUint32(data+4);
      limits(width,height);
      depth=bytes[data+8]; color=bytes[data+9];
      const allowed:Record<number,number[]>={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
      valid(allowed[color]?.includes(depth) && bytes[data+10]===0 && bytes[data+11]===0 && bytes[data+12]<=1);
    }
    valid(rangeCrc(bytes,at+4,end-4)===view.getUint32(end-4));
    if (imageStarted && name!=='IDAT') imageEnded=true;
    switch (name) {
      case 'IHDR':
        parts.push(bytes.subarray(at,end));
        break;
      case 'PLTE':
        valid(!palette && !imageStarted && !transparent && color!==0 && color!==4
          && size>=3 && size<=768 && size%3===0 && (color!==3 || size/3<=2**depth));
        palette=size/3;
        parts.push(bytes.subarray(at,end));
        break;
      case 'tRNS':
        valid(!transparent && !imageStarted && ((color===0 && size===2) || (color===2 && size===6) || (color===3 && size>0 && size<=palette)));
        transparent=true;
        parts.push(bytes.subarray(at,end));
        break;
      case 'IDAT':
        valid(!imageEnded && (color!==3 || palette>0));
        imageStarted=true;
        pixels+=size;
        parts.push(bytes.subarray(at,end));
        break;
      case 'IEND':
        valid(size===0 && end===bytes.length && pixels>0);
        parts.push(bytes.subarray(at,end));
        return {type:'image/png',width,height,orientation,parts};
      case 'eXIf':
        valid(!hasExif);
        hasExif=true;
        orientation=exifOrientation(bytes.subarray(data,end-4));
        break;
      default:
        // Reject unsupported critical chunks. Strip supplemental metadata,
        // including ICC/text profiles that could inflate independently.
        valid(name[0]===name[0].toLowerCase());
    }
    at=end;
  }
  throw new ChartImageError('IMAGE_INVALID','PNG data is incomplete.');
}

function jpeg(bytes: Uint8Array): InspectedImage {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const parts=[bytes.subarray(0,2)];
  let at=2, segments=0, width=0, height=0, scans=0, hasExif=false, orientation=1;
  const components = new Set<number>();
  while(at+1<bytes.length) {
    valid(++segments<=2048);
    const markerStart=at;
    valid(bytes[at++]===255);
    while(bytes[at]===255) at++;
    const marker=bytes[at++];
    if(marker===0xd9) {
      valid(at===bytes.length && scans>0 && width>0);
      parts.push(bytes.subarray(markerStart,at));
      return {type:'image/jpeg',width,height,orientation,parts};
    }
    valid(at+2<=bytes.length);
    const size=view.getUint16(at);
    const start=at+2,end=at+size;
    valid(size>=2 && end<=bytes.length);
    if(marker>=0xe0 && marker<=0xef || marker===0xfe) {
      if(marker===0xe1 && size>=8 && has(bytes,exifMagic,start)) {
        valid(!hasExif);
        hasExif=true;
        orientation=exifOrientation(bytes.subarray(start+exifMagic.length,end));
      }
      if(marker===0xe2 && size>=6) {
        need(!has(bytes,multiPictureMagic,start),'IMAGE_ANIMATED','Multiple-picture images are not supported. Upload a still PNG or JPEG.');
      }
      // Keep only narrowly defined colour decoding hints, not custom metadata.
      const jfif = marker===0xe0 && size===16 && has(bytes,[74,70,73,70,0],start)
        && bytes[end-1]===0 && bytes[end-2]===0;
      const adobe = marker===0xee && size===14 && has(bytes,[65,100,111,98,101],start);
      if(jfif || adobe) parts.push(bytes.subarray(markerStart,end));
      at=end;
      continue;
    }
    if(marker===0xc0 || marker===0xc1 || marker===0xc2) {
      valid(!width && !scans && size>=11 && bytes[start]===8);
      height=view.getUint16(start+1);width=view.getUint16(start+3);
      limits(width,height);
      const count=bytes[start+5];
      valid((count===1||count===3) && size===8+count*3);
      for(let i=0;i<count;i++) components.add(bytes[start+6+i*3]);
      valid(components.size===count);
    } else if(marker===0xda) {
      valid(width>0 && size>=8);
      const count=bytes[start];
      valid(count>=1 && count<=components.size && size===6+count*2);
      const seen=new Set<number>();
      for(let i=0;i<count;i++) seen.add(bytes[start+1+i*2]);
      valid(seen.size===count && [...seen].every(component=>components.has(component)));
    } else {
      // No DNL dimension rewrite, arithmetic coding, nested frames or other
      // structural extensions. The native decoder verifies actual Huffman data.
      valid(marker===0xdb && size>=67 || marker===0xc4 && size>=19 || marker===0xdd && size===4);
    }
    parts.push(bytes.subarray(markerStart,end));
    at=end;
    if(marker!==0xda) continue;
    scans++;
    while(at<bytes.length) {
      if(bytes[at]!==255) { at++; continue; }
      let next=at+1;
      while(bytes[next]===255) next++;
      const code=bytes[next];
      if(code===0 || code>=0xd0 && code<=0xd7) { at=next+1; continue; }
      break;
    }
    valid(at>end);
    parts.push(bytes.subarray(end,at));
  }
  throw new ChartImageError('IMAGE_INVALID','JPEG data is incomplete.');
}

type Matrix = [number,number,number,number,number,number];
function geometry(width: number,height: number,orientation: number) {
  const transformations:Record<number,Matrix> = {
    1:[1,0,0,1,0,0],2:[-1,0,0,1,width,0],3:[-1,0,0,-1,width,height],4:[1,0,0,-1,0,height],
    5:[0,1,1,0,0,0],6:[0,1,-1,0,height,0],7:[0,-1,-1,0,height,width],8:[0,-1,1,0,0,width],
  };
  return {width:orientation>=5?height:width,height:orientation>=5?width:height,matrix:transformations[orientation]};
}

async function rotate(bitmap: ImageBitmap, orientation: number): Promise<ImageBitmap> {
  const {width,height,matrix} = geometry(bitmap.width,bitmap.height,orientation);
  let canvas: OffscreenCanvas | HTMLCanvasElement;
  let context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
  if (typeof OffscreenCanvas === 'function') {
    const surface=new OffscreenCanvas(width,height);
    canvas=surface;
    context=surface.getContext('2d');
  } else {
    const surface=document.createElement('canvas');
    surface.width=width;
    surface.height=height;
    canvas=surface;
    context=surface.getContext('2d');
  }
  need(context,'IMAGE_DECODE','The browser could not create a local image canvas.');
  try {
    context.setTransform(...matrix);
    context.drawImage(bitmap,0,0);
    return await createImageBitmap(canvas);
  } finally {
    canvas.width=0;
    canvas.height=0;
  }
}

/** Preflight image structure and dimensions before handing sanitized bytes to
 * the browser. Output is already oriented; consumers should close it when done. */
export async function decodeChartImage(file: File): Promise<ImageBitmap> {
  need(Number.isSafeInteger(file.size)&&file.size>0&&file.size<=MAX_CHART_IMAGE_BYTES,
    'IMAGE_SIZE','Choose a PNG or JPEG image no larger than 5 MiB.');
  const declared=file.type.toLowerCase();
  need(['','application/octet-stream','image/png','image/jpeg','image/jpg'].includes(declared),
    'IMAGE_FORMAT','Only still PNG and JPEG images are supported.');
  let bytes: Uint8Array;
  try { bytes=new Uint8Array(await file.arrayBuffer()); }
  catch { throw new ChartImageError('IMAGE_INVALID','The browser could not read this image.'); }
  valid(bytes.length===file.size);
  const type = has(bytes,pngMagic) ? 'image/png' : has(bytes,[255,216,255]) ? 'image/jpeg' : undefined;
  need(type && (['','application/octet-stream'].includes(declared) || declared.replace('image/jpg','image/jpeg')===type),
    'IMAGE_FORMAT','The file contents do not match a still PNG or JPEG.');
  const inspected = type==='image/png' ? png(bytes) : jpeg(bytes);
  const blob = new Blob(inspected.parts.map(part=>new Uint8Array(part).buffer),{type:inspected.type});
  need(typeof createImageBitmap==='function','IMAGE_DECODE','This browser does not support local image decoding.');
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap=await createImageBitmap(blob,{imageOrientation:'none'});
    valid(bitmap.width===inspected.width && bitmap.height===inspected.height);
    if(inspected.orientation===1) {
      const result=bitmap;
      bitmap=undefined;
      return result;
    }
    return await rotate(bitmap,inspected.orientation);
  } catch(error) {
    if(error instanceof ChartImageError) throw error;
    throw new ChartImageError('IMAGE_DECODE','The browser could not decode this still chart image.');
  } finally {
    bitmap?.close();
  }
}
