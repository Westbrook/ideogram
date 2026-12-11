import type { IdeogramFormDraft } from '../schema/ideogram-types.js';

export interface IdeogramStarterPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly createDraft: () => IdeogramFormDraft;
}

function defaultGeneration(): IdeogramFormDraft['generation'] {
  return {
    model: 'ideogram-4.6-dev-fp8',
    aspectPreset: '1:1',
    width: '1024',
    height: '1024',
    steps: '12',
    seed: '',
    magicPrompt: false,
    renderingSpeed: 'DEFAULT',
    numImages: '1',
    negativePrompt: '',
    apiStyleType: 'AUTO',
    imageWeight: '',
  };
}

function emptyAttachments(): IdeogramFormDraft['attachments'] {
  return {
    referenceImages: [],
    maskImage: null,
    styleReferenceImages: [],
    characterReferenceImages: [],
  };
}

function defaultInstruction(): IdeogramFormDraft['instruction'] {
  return {
    highLevelInstruction:
      "Replace the red neon 'COLD BEER' sign on the upper-right wall with a warm green neon 'OPEN LATE' sign while keeping the rest of the dive bar scene identical.",
    contentChanges: [
      {
        id: 'cc-1',
        type: 'object_replace',
        desc: "Change the upper-right wall neon sign text to 'OPEN LATE' in glowing emerald-green neon glass tubing with soft green halation.",
      },
    ],
    contentPreserved: [
      {
        id: 'cp-1',
        type: 'preserve',
        desc: 'Both friends at the wooden bar counter, their outfits, faces, expressions, the two pint glasses, coasters, peanut bowl, brass taps, and pendant lamp.',
      },
    ],
    styleChanges: [],
    stylePreserved: [
      {
        id: 'sp-1',
        type: 'preserve',
        desc: 'Low-key 35mm tungsten film look, film grain, camera angle, and deep barroom shadows.',
      },
    ],
  };
}

export function createFocusedPhotoStudioDraft(): IdeogramFormDraft {
  return {
    operation: 'generate',
    generation: defaultGeneration(),
    caption: {
      highLevelDescription:
        'Three-quarter angle 35mm documentary photograph of a sunlit ceramicist workbench: one stoneware pour-over carafe and one ceramic dripper cone rest on a raw oak table beside a linen cloth.',
      styleEnabled: true,
      styleBranch: 'photo',
      aesthetics:
        'Tactile craft editorial realism, natural stoneware grain, unpolished matte glazes, subtle 35mm Portra film texture.',
      lighting:
        'Directional morning window light from camera-left raking across matte ceramic ridges, soft warm bounce off oak timber, defined cast shadows with no flat studio fill.',
      photo:
        '35mm color negative film photograph, 50mm f/1.8 lens, crisp focus on foreground stoneware vessels with soft background workshop bokeh.',
      medium: 'photograph',
      artStyle: '',
      colorPalette: ['#1B1613', '#4A382B', '#9E7B5B', '#D9C7B2', '#F4EFE6', '#3A5A40'],
      background:
        'Quiet ceramics studio interior with limewashed plaster wall and softly blurred wooden drying shelves in the background, raw oak workbench spanning the lower frame, no cluttered text signs or stickers.',
      elements: [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: true,
          yMin: '290',
          xMin: '210',
          yMax: '840',
          xMax: '535',
          text: '',
          desc: 'Wheel-thrown speckled buff stoneware pour-over carafe with a pinched spout and satin sage-ash glaze collar resting squarely on the oak table.',
          colorPalette: ['#D9C7B2', '#3A5A40', '#4A382B'],
        },
        {
          id: 'el-2',
          type: 'obj',
          bboxEnabled: true,
          yMin: '460',
          xMin: '565',
          yMax: '825',
          xMax: '795',
          text: '',
          desc: 'Fluted matte raw-clay V60 ceramic coffee dripper cone seated beside the carafe on a small stoneware saucer.',
          colorPalette: ['#9E7B5B', '#D9C7B2', '#1B1613'],
        },
        {
          id: 'el-3',
          type: 'obj',
          bboxEnabled: true,
          yMin: '710',
          xMin: '80',
          yMax: '935',
          xMax: '360',
          text: '',
          desc: 'Folded natural oatmeal-linen studio towel draped cleanly along the left foreground corner of the oak workbench.',
          colorPalette: ['#F4EFE6', '#9E7B5B'],
        },
      ],
    },
    instruction: defaultInstruction(),
    attachments: emptyAttachments(),
  };
}

export function createDiveBarPlaybookDraft(): IdeogramFormDraft {
  return {
    operation: 'generate',
    generation: defaultGeneration(),
    caption: {
      highLevelDescription:
        'Candid 35mm documentary photograph shot at a three-quarter angle along the customer side of a dimly lit old-fashioned dive bar: two close friends in their early thirties sit side by side on worn red vinyl barstools along the left customer edge of the scarred mahogany bar counter, laughing together over two cold, condensation-beaded pints of beer.',
      styleEnabled: true,
      styleBranch: 'photo',
      aesthetics:
        'moody, low-key, intimate dive-bar documentary realism, authentic unpolished textures, subtle 35mm tungsten film grain',
      lighting:
        'dim low-key tungsten lighting with deep rich shadows and high contrast, no bright studio fill; warm amber light pooling down from vintage stained-glass pendant lamps, glowing red neon reflections skimming across the scarred mahogany counter and wet glassware',
      photo:
        '35mm tungsten color film photograph, 50mm f/1.4 lens, strong shallow depth of field, tack-sharp focus on the two friends and their two beer glasses with pronounced creamy out-of-focus background bokeh blurring the back-bar bottles, distant lamps, and neon sign',
      medium: 'photograph',
      artStyle: '',
      colorPalette: [
        '#0E0907',
        '#1C110C',
        '#361E14',
        '#5A321C',
        '#8C4E22',
        '#C87B2E',
        '#F0B857',
        '#FDE09E',
        '#7A1612',
        '#D62E22',
        '#2F3A2B',
        '#1F2C3B',
        '#685B4D',
        '#BFA88B',
      ],
      background:
        'Dimly lit old-fashioned dive bar seen along a single scarred mahogany bar counter running diagonally from bottom-center-left into the shadowed right background. Both friends sit clearly on the left customer side of the counter; across the counter on the right bartender side sit brass draft taps mounted behind a recessed drip tray, stacked glassware, and a mirrored back bar of backlit liquor bottles melted into soft golden bokeh orbs. Dark aged wood paneling fades into deep shadow on the left wall with no extra lamps on the left edge and no cluttered signs.',
      elements: [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: true,
          yMin: '185',
          xMin: '25',
          yMax: '945',
          xMax: '415',
          text: '',
          desc: 'Left friend seated on a worn red vinyl barstool on the left customer side of the bar, closer to camera in three-quarter profile facing right toward his friend. Early 30s man with tousled dark brown hair and stubble, wearing an unbuttoned faded olive-green plaid brushed flannel over a heather grey t-shirt, laughing warmly with his right forearm resting on the customer edge of the bar.',
          colorPalette: ['#2F3A2B', '#685B4D', '#1C110C'],
        },
        {
          id: 'el-2',
          type: 'obj',
          bboxEnabled: true,
          yMin: '205',
          xMin: '360',
          yMax: '745',
          xMax: '650',
          text: '',
          desc: 'Right friend seated beside him further down the same left customer side of the bar counter, torso angled in three-quarter view toward the left friend and bar edge. Early 30s man with neat short beard and tortoiseshell glasses, wearing a structured faded navy denim trucker jacket with metal buttons and chest flap pockets over a dark charcoal henley, smiling warmly with his elbows resting on the customer side of the bar counter, holding no extra glass.',
          colorPalette: ['#1F2C3B', '#0E0907', '#BFA88B'],
        },
        {
          id: 'el-3',
          type: 'obj',
          bboxEnabled: true,
          yMin: '635',
          xMin: '360',
          yMax: '905',
          xMax: '515',
          text: '',
          desc: 'Left chilled standard 16oz pint glass of amber draft beer with dense creamy white foam, realistically proportioned and visibly beaded with glistening condensation droplets.',
          colorPalette: ['#C87B2E', '#F0B857', '#FDE09E'],
        },
        {
          id: 'el-4',
          type: 'obj',
          bboxEnabled: true,
          yMin: '615',
          xMin: '565',
          yMax: '885',
          xMax: '715',
          text: '',
          desc: 'Right chilled standard 16oz pint glass of golden draft beer with thick creamy white foam, realistically proportioned and visibly beaded with glistening condensation droplets.',
          colorPalette: ['#C87B2E', '#F0B857', '#FDE09E'],
        },
        {
          id: 'el-5',
          type: 'obj',
          bboxEnabled: true,
          yMin: '560',
          xMin: '290',
          yMax: '1000',
          xMax: '1000',
          text: '',
          desc: 'Long deeply scratched dark mahogany bar counter running diagonally from bottom-center-left to mid-right, separating the two friends on the left customer side from the bartender taps on the right, reflecting amber lamp pools and red neon.',
          colorPalette: ['#361E14', '#5A321C', '#D62E22'],
        },
        {
          id: 'el-6',
          type: 'obj',
          bboxEnabled: true,
          yMin: '0',
          xMin: '250',
          yMax: '175',
          xMax: '510',
          text: '',
          desc: 'Single primary vintage tarnished brass and amber stained-glass pendant lamp hanging low above the bar counter, glowing with a warm tungsten bulb.',
          colorPalette: ['#FDE09E', '#F0B857', '#8C4E22'],
        },
        {
          id: 'el-7',
          type: 'text',
          bboxEnabled: true,
          yMin: '65',
          xMin: '640',
          yMax: '205',
          xMax: '950',
          text: 'COLD BEER',
          desc: 'Glowing vintage red neon tube sign on the dark back wall, noticeably softened by shallow f/1.4 depth of field bokeh, uppercase retro sans-serif neon tubing with warm red halation.',
          colorPalette: ['#D62E22', '#7A1612'],
        },
      ],
    },
    instruction: defaultInstruction(),
    attachments: emptyAttachments(),
  };
}

export function createBauhausPosterDraft(): IdeogramFormDraft {
  return {
    operation: 'generate',
    generation: {
      ...defaultGeneration(),
      aspectPreset: '2:3',
      width: '832',
      height: '1216',
    },
    caption: {
      highLevelDescription:
        'A modernist jazz concert poster featuring bold geometric forms and crisp display typography.',
      styleEnabled: true,
      styleBranch: 'art_style',
      aesthetics: 'Clean Swiss grid, confident negative space, tactile matte cotton cardstock',
      lighting: 'Flat print-ink lighting with no 3D drop shadows',
      photo: '',
      medium: 'risograph print poster',
      artStyle:
        'Mid-century Bauhaus geometric abstraction, crisp screen-printed ink registration, subtle paper grain',
      colorPalette: ['#0F172A', '#1E293B', '#E8C97A', '#D93829', '#F8F5EE'],
      background:
        'Warm off-white textured matte cardstock filling the frame with clean equal margins.',
      elements: [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: true,
          yMin: '140',
          xMin: '140',
          yMax: '640',
          xMax: '860',
          text: '',
          desc: 'Overlapping crimson and ochre geometric arcs forming an abstract brass horn silhouette with crisp risograph overprint edges.',
          colorPalette: ['#D93829', '#E8C97A', '#0F172A'],
        },
        {
          id: 'el-2',
          type: 'text',
          bboxEnabled: true,
          yMin: '700',
          xMin: '140',
          yMax: '855',
          xMax: '860',
          text: 'MIDNIGHT BLUE',
          desc: 'Centered heavy uppercase geometric sans-serif display type printed in deep navy ink.',
          colorPalette: ['#0F172A'],
        },
      ],
    },
    instruction: defaultInstruction(),
    attachments: emptyAttachments(),
  };
}

export function createBlankStructuredDraft(): IdeogramFormDraft {
  return {
    operation: 'generate',
    generation: defaultGeneration(),
    caption: {
      highLevelDescription: '',
      styleEnabled: true,
      styleBranch: 'photo',
      aesthetics: '',
      lighting: '',
      photo: '',
      medium: 'photograph',
      artStyle: '',
      colorPalette: ['#141210', '#D9A05B', '#F5EFE6'],
      background: '',
      elements: [
        {
          id: 'el-1',
          type: 'obj',
          bboxEnabled: false,
          yMin: '180',
          xMin: '180',
          yMax: '820',
          xMax: '820',
          text: '',
          desc: '',
          colorPalette: [],
        },
      ],
    },
    instruction: defaultInstruction(),
    attachments: emptyAttachments(),
  };
}

export const IDEOGRAM_STARTER_PRESETS: readonly IdeogramStarterPreset[] = Object.freeze([
  {
    id: 'ceramics-studio',
    label: 'Ceramics Workbench (Photo · 3 Elements)',
    description:
      'Compact 3-element photographic scene with directional window light and [y, x] boxes.',
    createDraft: createFocusedPhotoStudioDraft,
  },
  {
    id: 'dive-bar-playbook',
    label: 'Dive Bar 35mm Film (Playbook Photo)',
    description:
      'Canonical low-key 35mm tungsten scene with shadow-floor palette and bokeh neon text.',
    createDraft: createDiveBarPlaybookDraft,
  },
  {
    id: 'bauhaus-poster',
    label: 'Bauhaus Risograph Poster (Art & Design)',
    description:
      'Non-photographic art_style branch (medium before art_style) with verbatim display type.',
    createDraft: createBauhausPosterDraft,
  },
  {
    id: 'blank',
    label: 'Blank Structured Prompt',
    description: 'Minimal starting form ready for custom authoring.',
    createDraft: createBlankStructuredDraft,
  },
]);
