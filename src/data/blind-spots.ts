/** Copy and presets of the bridge inspection tool (/blind-spots/). Figures come from the sources named beside them. */
import type { Way } from '@/lib/blind-spots/types';
/** Text, or text with links in it. */
export type Rich = string | (string | { label: string; href: string })[];

export interface WayCopy {
  id: Way;
  name: string;
  /** One line under the name. */
  note: string;
  /** Shown instead when the model has no place for it. */
  none: string;
}

/** In the order of the list: from least to most effort, then the camera that only looks. */
export const ways: readonly WayCopy[] = [
  {
    id: 'deck',
    name: 'On the deck',
    note: 'Standing, kneeling or leaning over the edge',
    none: 'No deck to stand on',
  },
  {
    id: 'ground',
    name: 'On the ground',
    note: 'Wherever it is dry and not too steep',
    none: 'No ground to stand on',
  },
  {
    id: 'ladder',
    name: 'Ladder',
    note: 'On nearly level ground, or on the deck',
    none: 'No level place for a ladder',
  },
  { id: 'boat', name: 'Boat', note: 'Standing in a small boat', none: 'No water in the model' },
  {
    id: 'boom',
    name: 'Boom lift',
    note: 'From level ground, or from the deck',
    none: 'No level place for a lift',
  },
  {
    id: 'under',
    name: 'Under-bridge unit',
    note: 'A truck on the deck with an arm below it',
    none: 'No room for the truck or its arm',
  },
  {
    id: 'rope',
    name: 'Rope access',
    note: 'Anywhere a person fits, hanging from the bridge',
    none: 'No room for a person on ropes',
  },
  { id: 'drone', name: 'Drone', note: 'Looks, but can’t touch', none: 'No room to fly' },
  {
    id: 'tops',
    name: 'Pier tops and ledges',
    note: 'If someone can get up there',
    none: 'None wide enough to stand on',
  },
  {
    id: 'inside',
    name: 'Closed rooms',
    note: 'If there is a hatch, for example into a box girder',
    none: 'None large enough to enter',
  },
];

export interface Example {
  id: 'sample' | 'truss' | 'scan';
  /** On its button. */
  name: string;
  /** Above the 3D view while it is open. */
  title: string;
  /** In public/, or nothing for the bridge that the code draws. */
  file?: string;
  /** What it is and who made it. Licences that ask for credit rely on this text. */
  about: Rich;
  /** Ticked when it opens. */
  ways: readonly Way[];
  /** Level of the water under it, when the file has neither ground nor water. */
  water?: number;
}

export const examples: readonly Example[] = [
  {
    id: 'sample',
    name: 'Girder bridge',
    title: 'Example: steel girder bridge',
    about: 'A made-up bridge that we drew to show how the tool works.',
    ways: ['deck', 'ground'],
  },
  {
    id: 'truss',
    name: 'Truss in Virginia',
    title: 'Real bridge: North Channel truss, Virginia',
    file: '/examples/blind-spots/north-channel-truss.ifc',
    about: [
      'The 1964 truss span of the Chesapeake Bay Bridge-Tunnel. The model was made from public maps and photos, not from drawings, so sizes are approximate and the condition of the bridge is not in it. We cut the span out of the ',
      {
        label: 'full model',
        href: 'https://github.com/buildingsmart-community/Community-Sample-Test-Files',
      },
      ' by buildingSMART Community Projects (MIT licence). Map data: © ',
      { label: 'OpenStreetMap contributors', href: 'https://www.openstreetmap.org/copyright' },
      '.',
    ],
    ways: ['deck', 'boat'],
    water: 0,
  },
  {
    id: 'scan',
    name: 'Scanned road bridge',
    title: 'Real bridge: laser scan of a road bridge',
    file: '/examples/blind-spots/road-bridge-scan.laz',
    about: [
      'A laser scan of a concrete bridge over a road. It is bridge 8 of ',
      { label: 'SemanticBridge', href: 'https://zenodo.org/records/18738225' },
      ' by Kellner, Ferrandon Cervantes, Pan, Lu, Brilakis and Reiterer (',
      { label: 'CC BY 4.0', href: 'https://creativecommons.org/licenses/by/4.0/' },
      '). We thinned it to a point every 10 cm and took out trees, traffic and the guard rails of the road below.',
    ],
    ways: ['deck', 'ground'],
  },
];

export const answers = [
  {
    id: 'reach',
    name: 'Within arm’s reach',
    note: 'An eye gets within 60 cm, at 30° or more to the surface',
  },
  {
    id: 'distance',
    name: 'Only from a distance',
    note: 'There is a line of sight, but nobody gets close',
  },
  { id: 'never', name: 'Never seen', note: 'No line of sight from any place you can be' },
] as const;

export const method = [
  {
    title: 'Find the places',
    body: 'The tool looks for floors wide enough to stand on, water a boat can float on, and air that a basket, a person on ropes or a drone fits into.',
  },
  {
    title: 'Follow the sight lines',
    body: 'Every surface is cut into patches. From each patch, lines go out in hundreds of directions until something blocks them.',
  },
  {
    title: 'Keep the best view',
    body: 'If a line passes a place where an eye can be, the patch is seen from there. The closest view counts, for each way of access.',
  },
  {
    title: 'Sort the surfaces',
    body: 'Within arm’s reach, only from a distance, or never seen. What stays hidden is grouped into places you can go and look for.',
  },
] as const;

/** What the answer rests on. `source` is shown under the rule. */
export const rules: readonly { term: string; body: string; source: Rich }[] = [
  {
    term: 'Arm’s reach',
    body: 'The eye is within 60 cm of the surface, at an angle of at least 30°.',
    source: [
      'The rule for direct visual testing of welds in ISO 17637. The US rules for hands-on inspection say “within arm’s length” (',
      {
        label: '23 CFR 650.305',
        href: 'https://www.ecfr.gov/current/title-23/chapter-I/subchapter-G/part-650/subpart-C/section-650.305',
      },
      ').',
    ],
  },
  {
    term: 'Smallest detail',
    body: '0.3 mm for every metre between the eye and the surface, and more at a slant. Surfaces seen at less than 10° don’t count.',
    source:
      'What a sharp eye can tell apart, one arcminute. Finding a real crack takes more: light, contrast, a clean surface. The 10° is our own choice.',
  },
  {
    term: 'People',
    body: 'Eyes 0.4 to 1.7 m above the feet, 60 cm of leaning, floors at least 60 cm wide with 1.2 m of headroom. On a ladder, the feet go up to the height you set.',
    source: 'Our own assumptions.',
  },
  {
    term: 'Boom lift',
    body: 'A riser of up to 7.4 m and an arm of up to 11.2 m, on ground that is level within 5°.',
    source: 'Fitted to the working figures of a Genie Z-60/37. The smaller size follows a Z-45.',
  },
  {
    term: 'Under-bridge unit',
    body: 'A truck-wide strip of deck, a mast down past the edge, and a straight arm of 9.4 m under the bridge, up to 12.2 m below the deck.',
    source: 'The figures of an Aspen Aerials A-30. The larger size follows an A-62.',
  },
  {
    term: 'Ropes and drones',
    body: 'A person on ropes needs a space 70 cm wide. A drone keeps 1.5 m from everything, or 40 cm in a cage.',
    source: 'Our own assumptions.',
  },
];

export const limits = [
  'It checks shape only. Light, dirt, paint, weather, traffic and permits decide what an inspector sees on the day.',
  'It checks no standard and no safety rule, and it does not replace an inspection plan by a qualified engineer.',
  'Space is split into cells of 20 cm or more, so an opening under about half a metre can count as too tight. In our example, coarser cells moved the shares by up to 3 points.',
  'Views through a narrow gap can be missed. In a check on the example, trying every viewpoint one by one found very few that the tool had not.',
  'Lifts and under-bridge units are simple stick models. Their reach charts, loads and set-up rules belong to the maker.',
  'A scan only holds what the scanner saw. Use one to find out what is within reach, and a model to find out what stays hidden.',
  'It believes the model. Bearings, pipes and plates that nobody modelled hide nothing here.',
] as const;

export const faq: readonly { id: string; q: string; a: Rich; open?: boolean }[] = [
  {
    id: 'files',
    q: 'Which files can I open?',
    a: 'Models as IFC, OBJ, STL, GLB or PLY, and scans as LAS, LAZ or PLY. An IFC model gives the best answer, because it names the parts. If the ground is in a file of its own, choose both files together. In a scan without classes, the tool works out the ground from the shape.',
    open: true,
  },
  {
    id: 'upload',
    q: 'Does my model leave my computer?',
    a: [
      'No. The file is read and checked in your browser. Nothing is uploaded, and closing the page forgets it. The tool uses these ',
      { label: 'open-source libraries', href: '/licences.txt' },
      '.',
    ],
  },
  {
    id: 'left-out',
    q: 'Why does part of the surface not count?',
    a: 'Faces that lie against other parts, in the ground or under water are left out of the shares, because nobody can look at them without taking the bridge apart, digging or diving. The page says how much that is.',
  },
  {
    id: 'long',
    q: 'What about a long bridge?',
    a: 'A bridge of more than about 115 m is checked in stretches of 100 m. Choose the stretch under the 3D view.',
  },
  {
    id: 'closest',
    q: 'Has this been done before?',
    a: [
      'The idea has. Japan’s National Institute for Land and Infrastructure Management showed a prototype “inspection 3D simulator” in ',
      {
        label: '2019',
        href: 'https://www.nilim.go.jp/lab/qbg/achievements/papers/pdf/201911_dourokaigi_1067.pdf',
      },
      '. Drone planners check photo coverage, and lift makers publish reach charts. We found no released tool that answers the question for any bridge model or scan. If you know one, tell us.',
    ],
  },
];
