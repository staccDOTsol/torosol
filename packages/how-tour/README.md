# How Tour

Give an existing page a short, guided walkthrough. A pointer and halo move between real controls. The last step stays in place until the reader closes or replays. The guide never clicks a target.

This local release candidate is for review. It requires a modern browser with native modal dialogs, AbortController, MutationObserver and matchMedia. The plain DOM entry has no runtime packages. The optional React entry accepts React 18 or 19. React 18.3.1 was tested.

## React

```jsx
import { HowTour } from '@staccdotsol/how-tour/react'
import '@staccdotsol/how-tour/style.css'

const steps = [
  {anchor: 'scope', bubble: 'Choose which items to show.'},
  {anchor: 'results', bubble: 'Open a result when ready.', isCta: true}
]

export function Guide() {
  return <HowTour steps={steps} sharePath="/browse">How</HowTour>
}
```

Put `data-how-step="scope"` and `data-how-step="results"` on your existing nodes. Keep the steps array stable between renders. Change `pageKey` and supply the new steps when the route changes. A ref exposes `open(step)`, `close()` and `refresh()`. The component renders its own non-submitting trigger.

## Plain DOM

```js
import { createHowTour } from '@staccdotsol/how-tour'
import '@staccdotsol/how-tour/style.css'

const tour = createHowTour({
  trigger: document.querySelector('#how'),
  steps: [
    {anchor: 'filters', bubble: 'Review your filters.'},
    {target: () => document.querySelector('[data-result]'),
     bubble: 'Inspect this result.', isCta: true}
  ],
  syncUrl: false
})
// At route teardown, call tour.destroy().
```

Without a bundler, load `style.css` as a stylesheet and import `core.js` from a same-origin module. Serve script and style files under the host’s content security policy. Keep the trigger a real button outside other forms and modals.

## Page contract

- Pass a trigger and an ordered `steps` array. Each step has a short, trusted `bubble` string and either a simple `anchor` name or a synchronous `target()` returning an element. `isCta` changes the final highlight color only.
- By default the document is searched. Set `root` to narrow the lookup. Keep anchors unique. Use a resolver for alternate layouts or conditional results. Return null when an action is unavailable.
- Call after the route mounts. Missing, hidden and inert steps are skipped. With no valid anchor the guide stays closed and shows an availability message or calls `onUnavailable()`. Pass `onStep(n)` and `onClose()` for local coordination. No event data is transmitted.
- The default `interval` is 2200 ms, minimum 1000. Manual arrows or navigation pause autoplay. Pause, resume, replay, Esc and Tab work inside the modal. Reduced motion disables transitions and initial autoplay. Replay explicitly restarts progression. Returning from a hidden tab remains paused.
- Step numbers are one-based positions in the authored sequence. The URL reads `?how` and `?how=N`. The default host integration writes query state with history. On a configured route, `pathBase="/wrap/how"` and `exitPath="/wrap"` support `/wrap/how/N`. The host must serve those routes. A router that owns history should use `syncUrl: false` and its own ref or controller.
- `sharePath` is opt-in. Supply only a constant public path such as `/browse` or `./index.html`. On HTTP(S), a path beginning with / includes the current origin, including its port, in the copied link. Use only on a public origin. A path beginning with ./ remains relative. File demos copy a relative link. Absolute external URLs, arbitrary query strings and fragments are rejected. The clipboard can be unavailable. The component reports failure if the write fails.
- For personal, privileged and wallet pages omit `sharePath` **and** set `syncUrl: false`. Never interpolate identifiers, amounts, account data, free-form input or secrets into paths, labels or analytics. The package does not read target text or provide network, telemetry, trading, payment or form actions.

Guard global shortcuts and delegated actions while a walkthrough is open, including capture listeners. Ignore events from the trigger and `.how-layer`. A URL-driven `onStep` can run during initial binding, before the React controller ref is ready.

Use `refresh()` after non-DOM layout changes. Call `destroy()` when the host unmounts. Test each route at its shortest supported viewport. Keep tips short and independently visible with larger text. Native apps need their own focus and target adapters.

## Styling

Load `style.css` once. The optional `how-trigger` class styles the opener. Override `--tour-ink`, `--tour-paper`, `--tour-accent` and `--tour-finish` on the document, then verify contrast. The overlay is attached to the document body. See [origin and release status](NOTICE.md).
