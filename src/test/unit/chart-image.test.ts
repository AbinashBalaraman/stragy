import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_CHART_IMAGE_BYTES, decodeChartImage } from '../../client/chartImage';

const SYNTHETIC_JPEG = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQEBAQIBAQECAgICAgQDAgICAgUEBAMEBgUGBgYFBgYGBwkIBgcJBwYGCAsICQoKCgoKBggLDAsKDAkKCgr/wgALCAADAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//aAAgBAQAAAAFz/8QAFhABAQEAAAAAAAAAAAAAAAAABQcC/9oACAEBAAEFAjI/NNG//8QAHRAAAQIHAAAAAAAAAAAAAAAAAgAEAQMGIVFScf/aAAgBAQAGPwJuUaQa3kDtjq//xAAWEAEBAQAAAAAAAAAAAAAAAAABAHH/2gAIAQEAAT8hWGUrjP/aAAgBAQAAABD/AP/EABYQAQEBAAAAAAAAAAAAAAAAAAERAP/aAAgBAQABPxCuElCqrv8A/9k='; // A generated grayscale 2×3 progressive fixture, not a screenshot.
const bitmap = (width:number,height:number) => ({width,height,close:vi.fn()});
const native = vi.fn();
const drawImage = vi.fn();
const setTransform = vi.fn();
class FixtureCanvas {
  constructor(public width:number, public height:number) {}
  getContext() { return {drawImage,setTransform}; }
}
beforeEach(()=>{
  native.mockReset();drawImage.mockReset();setTransform.mockReset();
  vi.stubGlobal('createImageBitmap',native);
  vi.stubGlobal('OffscreenCanvas',FixtureCanvas);
});
afterEach(()=>{vi.unstubAllGlobals();});

function crc(bytes: Buffer) {
  let state=0xffffffff;
  for(const byte of bytes) {
    state^=byte;
    for(let n=0;n<8;n++) state=(state>>>1)^((state&1)?0xedb88320:0);
  }
  return (state^0xffffffff)>>>0;
}
function chunk(name:string,body=Buffer.alloc(0)) {
  const head=Buffer.alloc(4),sum=Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const joined=Buffer.concat([Buffer.from(name),body]);
  sum.writeUInt32BE(crc(joined));
  return Buffer.concat([head,joined,sum]);
}
const matrixHeader = Buffer.from([137,80,78,71,13,10,26,10]);
function tiff(orientation:number,little=true) {
  const bytes=Buffer.alloc(26);
  bytes.write(little?'II':'MM');
  if(little) {
    bytes.writeUInt16LE(42,2);bytes.writeUInt32LE(8,4);bytes.writeUInt16LE(1,8);
    bytes.writeUInt16LE(0x0112,10);bytes.writeUInt16LE(3,12);bytes.writeUInt32LE(1,14);bytes.writeUInt16LE(orientation,18);
  } else {
    bytes.writeUInt16BE(42,2);bytes.writeUInt32BE(8,4);bytes.writeUInt16BE(1,8);
    bytes.writeUInt16BE(0x0112,10);bytes.writeUInt16BE(3,12);bytes.writeUInt32BE(1,14);bytes.writeUInt16BE(orientation,18);
  }
  return bytes;
}
function png(width=2,height=3,ancillary:Buffer[]=[]) {
  const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  const scan=deflateSync(Buffer.from([0,255,0,0,0,255,0, 0,0,0,255,60,60,60, 0,200,200,200,255,255,255]));
  return Buffer.concat([matrixHeader,chunk('IHDR',header),...ancillary,chunk('IDAT',scan),chunk('IEND')]);
}
function jpgWith(marker:number,payload:Buffer) {
  const jpeg=Buffer.from(SYNTHETIC_JPEG,'base64');
  const tag=Buffer.alloc(4);tag[0]=0xff;tag[1]=marker;tag.writeUInt16BE(payload.length+2,2);
  return Buffer.concat([jpeg.subarray(0,2),tag,payload,jpeg.subarray(2)]);
}
function file(body:Buffer,type='image/png') {return new File([new Uint8Array(body).buffer],'never-read-chart-filename.png',{type});}
async function reject(chart:File,code:string) {
  await expect(decodeChartImage(chart)).rejects.toMatchObject({code});
  expect(native).not.toHaveBeenCalled();
}

describe('local chart image preflight',()=>{
  it('accepts a valid bounded PNG, strips metadata and never reads the file name',async()=>{
    const chart=file(png(2,3,[chunk('tEXt',Buffer.from('SecretMeta\x00do-not-forward'))]));
    Object.defineProperty(chart,'name',{get(){throw new Error('filename is private');}});
    const image=bitmap(2,3);
    native.mockResolvedValue(image);
    expect(await decodeChartImage(chart)).toBe(image);
    const blob=native.mock.calls[0][0] as Blob;
    expect(blob.type).toBe('image/png');
    expect(Buffer.from(await blob.arrayBuffer()).includes('SecretMeta')).toBe(false);
    expect(native.mock.calls[0][1]).toEqual({imageOrientation:'none'});
    expect(image.close).not.toHaveBeenCalled();
  });
  it('normalizes JPEG EXIF orientation and disposes the original image',async()=>{
    const original=bitmap(2,3), rotated=bitmap(3,2);
    native.mockResolvedValueOnce(original).mockResolvedValueOnce(rotated);
    const jpeg=jpgWith(0xe1,Buffer.concat([Buffer.from([69,120,105,102,0,0]),tiff(6,false)]));
    expect(await decodeChartImage(file(jpeg,'image/jpeg'))).toBe(rotated);
    expect(setTransform).toHaveBeenCalledWith(0,1,-1,0,3,0);
    expect(drawImage).toHaveBeenCalledWith(original,0,0);
    expect(original.close).toHaveBeenCalledOnce();
    const blob=native.mock.calls[0][0] as Blob;
    expect(Buffer.from(await blob.arrayBuffer()).includes('Exif')).toBe(false);
  });
  it('normalizes PNG EXIF including mirrored transforms',async()=>{
    const original=bitmap(2,3), rotated=bitmap(3,2);
    native.mockResolvedValueOnce(original).mockResolvedValueOnce(rotated);
    expect(await decodeChartImage(file(png(2,3,[chunk('eXIf',tiff(7))])))).toBe(rotated);
    expect(setTransform).toHaveBeenCalledWith(0,-1,-1,0,3,2);
  });
  it('accepts exactly 5 MiB after metadata accounting but rejects the next byte even below a 7M base64 character ceiling',async()=>{
    const payload=Buffer.alloc(MAX_CHART_IMAGE_BYTES-png().length-12);
    payload.write('label\0');
    const source=png(2,3,[chunk('tEXt',payload)]);
    expect(source.length).toBe(MAX_CHART_IMAGE_BYTES);
    const tooLarge=png(2,3,[chunk('tEXt',Buffer.concat([payload,Buffer.alloc(1)]))]);
    expect(tooLarge.toString('base64').length).toBeLessThan(7_000_000);
    await reject(file(tooLarge),'IMAGE_SIZE');
    const image=bitmap(2,3);
    native.mockResolvedValueOnce(image);
    expect(await decodeChartImage(file(source))).toBe(image);
    expect((native.mock.calls[0][0] as Blob).size).toBe(png().length);
  });
  it('rejects oversize files without reading bytes, and dimensions before native decoding',async()=>{
    const oversized=file(Buffer.alloc(MAX_CHART_IMAGE_BYTES+1));
    const spy=vi.spyOn(oversized,'arrayBuffer');
    await reject(oversized,'IMAGE_SIZE');
    expect(spy).not.toHaveBeenCalled();
    await reject(file(png(4097,1)),'IMAGE_DIMENSIONS');
    await reject(file(png(4096,4096)),'IMAGE_DIMENSIONS');
    const jpeg=Buffer.from(SYNTHETIC_JPEG,'base64');
    const frame=jpeg.indexOf(Buffer.from([255,194]));
    jpeg.writeUInt16BE(5000,frame+7);
    await reject(file(jpeg,'image/jpeg'),'IMAGE_DIMENSIONS');
  });
  it('rejects SVG, malformed images, animation, and JPEG multiple pictures before decode',async()=>{
    await reject(file(Buffer.from('<svg/>'),'image/svg+xml'),'IMAGE_FORMAT');
    await reject(file(png(),'image/jpeg'),'IMAGE_FORMAT');
    await reject(file(png().subarray(0,-4)),'IMAGE_INVALID');
    await reject(file(png(2,3,[chunk('acTL',Buffer.alloc(8))])),'IMAGE_ANIMATED');
    await reject(file(jpgWith(0xe2,Buffer.from([77,80,70,0])),'image/jpeg'),'IMAGE_ANIMATED');
    await reject(file(Buffer.concat([Buffer.from(SYNTHETIC_JPEG,'base64'),Buffer.from([1])]),'image/jpeg'),'IMAGE_INVALID');
    await reject(file(png(2,3,[chunk('eXIf',tiff(9))])),'IMAGE_INVALID');
    const bad=png();bad[30]^=1;
    await reject(file(bad),'IMAGE_INVALID');
  });
  it('closes wrong-size native results and exposes only safe decode errors',async()=>{
    const unexpected=bitmap(3,2);
    native.mockResolvedValueOnce(unexpected);
    await expect(decodeChartImage(file(png()))).rejects.toMatchObject({code:'IMAGE_INVALID'});
    expect(unexpected.close).toHaveBeenCalledOnce();
    native.mockRejectedValueOnce(new Error('arbitrary local metadata'));
    await expect(decodeChartImage(file(png()))).rejects.toMatchObject({code:'IMAGE_DECODE',message:'The browser could not decode this still chart image.'});
  });
});
