/**
 * Curated visual Look presets and Lighting/Mood modifier chips for Canvas Pro & Boards Pro.
 * Each Look encapsulates its underlying Ideogram `photo` vs `art_style` branch so mutual
 * exclusivity is enforced automatically without exposing API terminology.
 */
import type { AbstractLookPreset } from './abstract-scene-model.js';

export const ABSTRACT_LOOK_PRESETS: readonly AbstractLookPreset[] = Object.freeze([
  {
    id: 'look_35mm_doc',
    name: '35mm Documentary',
    category: 'photography',
    tagline: 'Natural grain, candid editorial warmth',
    swatches: ['#3A2F26', '#A67C52', '#EFE8DC'],
    branch: 'photo',
    aesthetics: 'natural 35mm film grain, lived-in editorial authenticity, subtle tonal roll-off',
    lighting: 'directional natural daylight with soft window falloff',
    medium: '35mm documentary photograph',
    signature: 'candid editorial photography, 50mm prime lens, shallow depth of field',
  },
  {
    id: 'look_studio_product',
    name: 'Studio Product',
    category: 'photography',
    tagline: 'Crisp key light, tactile material clarity',
    swatches: ['#1F2329', '#7B8494', '#F4F5F7'],
    branch: 'photo',
    aesthetics: 'clean commercial studio minimalism, crisp tactile surface micro-contrast',
    lighting: 'diffused overhead softbox key light with gentle edge rim fill',
    medium: 'medium-format studio photograph',
    signature: 'commercial product photography, 85mm macro lens, razor-sharp focus',
  },
  {
    id: 'look_neon_cinema',
    name: 'Neon Cinema',
    category: 'photography',
    tagline: 'Moody tungsten & practical night glow',
    swatches: ['#141824', '#E14B32', '#F4B942'],
    branch: 'photo',
    aesthetics: 'cinematic night atmosphere, rich shadow depth, halation around practicals',
    lighting: 'warm tungsten and neon practicals against deep indigo shadow fill',
    medium: '35mm anamorphic cinema still',
    signature: 'cinematic night photography, subtle film halation, shallow focus',
  },
  {
    id: 'look_airy_editorial',
    name: 'Airy Editorial',
    category: 'photography',
    tagline: 'Bright, sunlit, architectural calm',
    swatches: ['#D8CFC2', '#A8B7A2', '#FAF8F4'],
    branch: 'photo',
    aesthetics: 'luminous minimalist lifestyle tone, clean highlights, gentle organic texture',
    lighting: 'bright diffused morning sunlight with soft bounce fill',
    medium: 'natural-light editorial photograph',
    signature: 'high-key lifestyle photography, medium format clarity, balanced exposure',
  },
  {
    id: 'look_risograph',
    name: 'Risograph Print',
    category: 'art',
    tagline: 'Overprinted inks, tactile paper grain',
    swatches: ['#1B2A4A', '#D94330', '#F4EBD9'],
    branch: 'art_style',
    aesthetics: 'bold Swiss modernist poster geometry, halftone ink grain, off-white cotton stock',
    lighting: 'flat graphic print illumination with crisp ink contrast',
    medium: 'risograph screenprint poster',
    signature: 'two-tone risograph printmaking with slight ink overprint registration',
  },
  {
    id: 'look_editorial_gouache',
    name: 'Editorial Gouache',
    category: 'art',
    tagline: 'Matte brushwork, storybook color harmony',
    swatches: ['#2C4A52', '#D97B48', '#F2E3C9'],
    branch: 'art_style',
    aesthetics: 'rich matte pigment opacity, expressive mid-century editorial warmth',
    lighting: 'soft painterly ambient glow with warm directional highlights',
    medium: 'hand-painted gouache illustration on cold-press paper',
    signature: 'contemporary editorial gouache illustration, visible brush edges',
  },
  {
    id: 'look_swiss_graphic',
    name: 'Swiss Graphic',
    category: 'art',
    tagline: 'Precision grid, bold typographic contrast',
    swatches: ['#111214', '#2563EB', '#F6F6F4'],
    branch: 'art_style',
    aesthetics: 'disciplined international typographic style, crisp edges, high-contrast negative space',
    lighting: 'even flat graphic studio lighting',
    medium: 'modernist vector graphic design',
    signature: 'Swiss modernist graphic poster design, clean geometric forms',
  },
  {
    id: 'look_tactile_3d',
    name: 'Tactile 3D Clay',
    category: 'art',
    tagline: 'Soft matte forms, studio diorama bounce',
    swatches: ['#3E4C59', '#E07A5F', '#F4F1DE'],
    branch: 'art_style',
    aesthetics: 'playful sculptural minimalism, soft matte clay and anodized metal materials',
    lighting: 'soft global illumination with warm key light and gentle ambient occlusion',
    medium: 'stylized 3D studio render',
    signature: 'tactile matte 3D miniature art direction, soft physically based shading',
  },
]);

export const LIGHTING_MOOD_CHIPS: readonly { readonly id: string; readonly label: string; readonly value: string }[] =
  Object.freeze([
    {
      id: 'morning-sun',
      label: 'Morning Sun',
      value: 'warm raking morning sunlight with crisp soft-edged shadows',
    },
    {
      id: 'overcast-soft',
      label: 'Soft Overcast',
      value: 'even diffused overcast daylight with gentle shadow transitions',
    },
    {
      id: 'golden-hour',
      label: 'Golden Hour',
      value: 'low amber golden-hour sun with long warm rim highlights',
    },
    {
      id: 'studio-key',
      label: 'Studio Softbox',
      value: 'controlled overhead studio softbox key with clean fill',
    },
    {
      id: 'dramatic-chiaroscuro',
      label: 'Dramatic Shadow',
      value: 'high-contrast directional side key light with deep moody shadows',
    },
    {
      id: 'neon-night',
      label: 'Neon Night',
      value: 'glowing practical neon and warm tungsten against deep night ambient',
    },
  ]);

export function findLookPresetById(id: string | null | undefined): AbstractLookPreset | undefined {
  if (!id) return undefined;
  return ABSTRACT_LOOK_PRESETS.find((preset) => preset.id === id);
}
