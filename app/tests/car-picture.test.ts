import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { carPictureFromPackage } from '../src/data/cloud/carPicture.ts';

const png = (label: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...strToU8(label)]);

test('resource package prefers the same order as the original app (tripsum, components, body)', async () => {
  const bytes = zipSync({
    'carpic_body.png': png('body'),
    'carpic_for_components.png': png('components'),
    'carpic_for_tripsum.png': png('tripsum'),
  });
  const url = await carPictureFromPackage(bytes);
  assert.ok(url?.startsWith('data:image/png;base64,'));
  const decoded = Buffer.from(url!.slice('data:image/png;base64,'.length), 'base64');
  assert.match(decoded.toString('latin1'), /tripsum/);

  const withoutTripsum = zipSync({ 'carpic_body.png': png('body'), 'carpic_for_components.png': png('components') });
  const second = await carPictureFromPackage(withoutTripsum);
  assert.match(Buffer.from(second!.split(',')[1]!, 'base64').toString('latin1'), /components/);
});

test('nested folder paths and fallback car png are accepted', async () => {
  const bytes = zipSync({ 'pkg/png/carpic_body.png': png('nested-body'), 'readme.txt': strToU8('ignore') });
  const url = await carPictureFromPackage(bytes);
  assert.match(Buffer.from(url!.split(',')[1]!, 'base64').toString('latin1'), /nested-body/);

  const fallback = zipSync({ 'dir/car_other.png': png('fallback'), 'dir/logo.png': png('logo') });
  const picked = await carPictureFromPackage(fallback);
  assert.match(Buffer.from(picked!.split(',')[1]!, 'base64').toString('latin1'), /fallback/);
});

test('non-zip or png-less package returns null', async () => {
  assert.equal(await carPictureFromPackage(strToU8('{"code":401}')), null);
  assert.equal(await carPictureFromPackage(zipSync({ 'note.txt': strToU8('no image') })), null);
});
