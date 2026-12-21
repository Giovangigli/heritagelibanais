export const STUDIO_IMAGE_LIMIT = 10 * 1024 * 1024;

const extensions = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
]);

export function isStudioImageType(type) {
  return ['image/png', 'image/jpeg', 'image/webp'].includes(type);
}

export function studioFileImageType(file) {
  const extension = file.name.match(/\.([^./\\]+)$/)?.[1]?.toLowerCase();
  const fromName = extensions.get(extension);
  if (extension && !fromName) return null;
  if (!file.type) return fromName ?? null;
  return isStudioImageType(file.type) && (!fromName || fromName === file.type) ? file.type : null;
}

function hasBytes(bytes, offset, expected) {
  return expected.every((value, index) => bytes[offset + index] === value);
}

export function detectedStudioImageType(bytes) {
  if (
    bytes.length >= 33 &&
    hasBytes(bytes, 0, [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  ) return 'image/png';

  if (bytes.length > 4 && hasBytes(bytes, 0, [255, 216, 255])) return 'image/jpeg';

  if (
    bytes.length >= 20 &&
    hasBytes(bytes, 0, [82, 73, 70, 70]) &&
    hasBytes(bytes, 8, [87, 69, 66, 80, 86, 80, 56]) &&
    [32, 76, 88].includes(bytes[15]) &&
    new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 === bytes.length
  ) return 'image/webp';

  return null;
}
