# Settings

Open **Settings** from the button above the game. Changes apply immediately and are remembered by the browser for every game.

![The Settings dialog](./images/settings-modal.webp)

## Skip boot animation

When off, every game starts with a two-second Pecten boot animation: the logo spins in and the name is typed out. Press any GBA button (keyboard, controller, or touch) to skip it. The emulated console draws it, but it is Pecten's own animation, not the original Game Boy Advance boot sequence. Games resumed from where you left off skip it. See [HLE BIOS](../rust-core/bios.md#boot-animation) for how it works.

## Game speed

| Option | Speed | Use it for |
| --- | --- | --- |
| Slow | ×0.5 | tricky sections |
| Normal | ×1 | normal play, 59.73 frames per second like the console |
| Fast | ×2 | skipping dialogue and grinding |
| Super | ×4 | long walks and grinding |

Sound plays at the same speed as the game, so its pitch rises at Fast and Super and drops at Slow. On slower devices, Super may not reach four times normal speed.

## Shaders

Effects that make the picture look like the Game Boy Advance's own LCD screen, as players and modders often add to older games. Off is the default.

![The Shaders setting, with LCD + Blur selected](./images/settings-shaders.webp)

Each option adds one effect to the one before it:

| Option | Effect |
| --- | --- |
| Off | the raw pixels, as the console renders them |
| Colour | softer, less saturated colours, as on the GBA's unlit screen that games were coloured for |
| LCD | Colour, plus the thin dark grid between the screen's pixels |
| LCD + Blur | LCD, plus each frame blended with the previous one, like the screen's slow response |

The blur also smooths the flicker some games use for transparency, such as Golden Sun's Psynergy effects, which otherwise shimmer on a modern screen. Fast-moving scenes look slightly smeared with it, as on the original console.

The change shows at once, even while the game is paused, so you can compare the options on the same frame.

::: info Good to know
- **The grid needs a large picture.** It is drawn at your screen's full resolution and fades out when each GBA pixel covers fewer than about four screen pixels, for example in a small browser window on a standard-resolution monitor. Phones and high-resolution laptop screens show it. When it has faded out, LCD looks the same as Colour.
- **Browser support:** the shaders use WebGL2, available in current versions of Chrome, Edge, Firefox, and Safari (15 and later). Without it the game shows the raw pixels.
- **Screenshots** in the library and in save slots are always the raw pixels, whatever you choose here.
:::

## Sound

The speaker button mutes and unmutes the game; the slider sets the volume. Browsers only allow sound after you interact with the page, so audio starts on your first key press, click, or tap. On iPhone and iPad, sound plays even with the Silent switch on (iOS 17 and later), like a video or music app.

## Controls

Changes which keys and controller buttons press each GBA button. Pick **Keyboard** or **Controller**, choose a slot, and press the key or button to use. The changes apply to every game.

- Each GBA button has two slots, so two keys or buttons can do the same thing.
- An input that already presses another GBA button moves to the new one.
- <kbd>P</kbd>, <kbd>F2</kbd>, <kbd>F4</kbd>, <kbd>Esc</kbd>, <kbd>Ctrl</kbd>, <kbd>Alt</kbd>, and <kbd>⌘</kbd> cannot be used.
- Press <kbd>Esc</kbd> or choose the slot again to cancel.
- **Reset to defaults** restores the selected device only.
- The left stick always works as the D-pad and cannot be changed.

**Controller** also shows the detected controllers and the buttons being pressed. Keys and controllers do not reach the game while Settings is open. See [Controls and Shortcuts](./controls.md) for the defaults.

## Touch controls

Shows the on-screen GBA buttons. It is on by default on phones and tablets and off on computers. The **Touch** button above the game toggles the same setting. The buttons hide while you play with a [game controller](./controls.md#game-controllers) and come back when you touch the screen. See [Desktop and Mobile Play](./play-modes.md) for the layouts.

The on-screen buttons and the keyboard work together, so you can use both at once.

## Haptic feedback

A short vibration when you press an on-screen button:

| Option | Effect |
| --- | --- |
| None | no vibration |
| Light | short tick (30 ms) |
| Hard | longer tick (60 ms) |

The D-pad never vibrates, because its direction changes too often while you steer.

::: info Device support
- **Android (Chrome and other Chromium browsers):** uses the phone's vibration motor. Nothing happens while the ringer is on Silent, or when *Settings → Vibration & haptics → Touch feedback* is off.
- **iPhone (iOS 18 and later):** plays the system haptic. Light and Hard feel the same. iOS only allows the haptic when a finger lifts, so the tick plays on release instead of on press. Nothing happens when *Settings → Sounds & Haptics → System Haptics* is off.
- **Computers and browsers without vibration support:** the setting has no effect.
:::

## Theme

Colours of the touch controls and of the play screen while touch controls are shown. Seven themes are available: Pecten, Indigo GBA, Electric Pikachu, Emerald, Fire Red, Hyrule, and OLED Silver.

<div class="theme-gallery">
  <figure><img src="./images/mobile-portrait.webp" alt="Pecten theme" /><figcaption>Pecten</figcaption></figure>
  <figure><img src="./images/theme-pikachu.webp" alt="Electric Pikachu theme" /><figcaption>Electric Pikachu</figcaption></figure>
  <figure><img src="./images/theme-emerald.webp" alt="Emerald theme" /><figcaption>Emerald</figcaption></figure>
  <figure><img src="./images/theme-oled-silver.webp" alt="OLED Silver theme" /><figcaption>OLED Silver</figcaption></figure>
</div>

OLED Silver uses a pure black background, which saves battery on OLED screens.

<style>
.theme-gallery { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 16px; margin: 16px 0; }
.theme-gallery figure { margin: 0; text-align: center; }
.theme-gallery img { border-radius: 12px; border: 1px solid var(--vp-c-divider); }
.theme-gallery figcaption { margin-top: 6px; font-size: 13px; color: var(--vp-c-text-2); }
</style>
