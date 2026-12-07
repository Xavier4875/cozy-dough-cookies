// Mascot poses are WebP, 520px tall — they render 170 CSS px tall, so that's
// 3x for high-density phone screens. Full-size PNG originals are kept outside
// the app, in image-originals/mascot/ at the project root.
import enjoyingACookie from '../assets/mascot/enjoying_a_cookie.webp';
import bakingCookies from '../assets/mascot/baking_cookies.webp';
import drinkingHotChocolate from '../assets/mascot/drinking_hot_chocolate.webp';
import goingForAStroll from '../assets/mascot/going_for_a_stroll.webp';
import roastingMarshmallow from '../assets/mascot/roasting_marshmallow.webp';
import takingCookiesOutOfOven from '../assets/mascot/taking_cookies_out_of_oven.webp';
import sleeping from '../assets/mascot/sleeping.webp';
import christmasPresentAndTree from '../assets/mascot/christmas/present_and_tree.webp';
import christmasRollingDough from '../assets/mascot/christmas/rolling_dough.webp';
import christmasBuildingASnowman from '../assets/mascot/christmas/building_a_snowman.webp';
import christmasDecoratingTheTree from '../assets/mascot/christmas/decorating_the_tree.webp';

const EVERYDAY_POSES = [
  enjoyingACookie,
  bakingCookies,
  drinkingHotChocolate,
  goingForAStroll,
  roastingMarshmallow,
  takingCookiesOutOfOven,
  sleeping,
];

// Same format as the everyday poses (transparent WebP, 520px tall), in assets/mascot/christmas/.
const CHRISTMAS_POSES = [
  christmasPresentAndTree,
  christmasRollingDough,
  christmasBuildingASnowman,
  christmasDecoratingTheTree,
];

// Which set Mr. Chip rotates through. Set to false after the season to bring the everyday
// poses back.
const CHRISTMAS = true;

export const MASCOT_IMAGES = CHRISTMAS ? CHRISTMAS_POSES : EVERYDAY_POSES;

function shuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

let deck = shuffle(MASCOT_IMAGES);
let pointer = 0;

// Draws the next mascot pose from a shuffled deck shared across the whole
// app — every pose appears once before any repeats, rather than plain
// per-call randomness (which could show the same pose twice in a row).
export function nextMascotImage() {
  if (pointer >= deck.length) {
    const previousLast = deck[deck.length - 1];
    const reshuffled = shuffle(MASCOT_IMAGES);
    // With fewer than 2 poses there's no other slot to swap with — leave
    // the deck as-is rather than swap reshuffled[0] with an out-of-bounds
    // index (which would silently set it to undefined).
    if (reshuffled.length > 1 && reshuffled[0] === previousLast) {
      const swapWith = 1 + Math.floor(Math.random() * (reshuffled.length - 1));
      [reshuffled[0], reshuffled[swapWith]] = [reshuffled[swapWith], reshuffled[0]];
    }
    deck = reshuffled;
    pointer = 0;
  }
  const image = deck[pointer];
  pointer += 1;
  return image;
}
