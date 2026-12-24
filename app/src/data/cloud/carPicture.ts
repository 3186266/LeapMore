// 小零助手同款 2D 车图资源包解析：/carpicture/key/package 返回 zip，
// 按 Lep3.a 的优先级从包内取 PNG（carpic_for_tripsum → carpic_for_components → carpic_body）。
const carPictureNames = ['carpic_for_tripsum.png', 'carpic_for_components.png', 'carpic_body.png'];

function base64Of(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function basename(name: string): string {
  return name.replace(/\\/g, '/').split('/').pop()?.trim() ?? '';
}

export async function carPictureFromPackage(bytes: Uint8Array): Promise<string | null> {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return null;
  const { unzipSync } = await import('fflate');
  const files = unzipSync(bytes, {
    filter: file => {
      const name = basename(file.name).toLowerCase();
      return name.endsWith('.png') || name.endsWith('.jpg') || name.endsWith('.jpeg') || name.endsWith('.webp');
    },
  });
  const rank = (name: string) => {
    const base = basename(name).toLowerCase();
    const index = carPictureNames.indexOf(base);
    if (index >= 0) return index;
    return carPictureNames.length + (base.endsWith('.png') && /car/.test(base) ? 0 : 1);
  };
  const names = Object.keys(files).sort((a, b) => rank(a) - rank(b));
  for (const name of names) {
    const file = files[name];
    if (!file || file.length < 8 || file[0] !== 0x89 || file[1] !== 0x50 || file[2] !== 0x4e || file[3] !== 0x47) continue;
    return 'data:image/png;base64,' + base64Of(file);
  }
  return null;
}
