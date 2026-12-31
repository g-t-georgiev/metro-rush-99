# Metro Rush 99 — Official Driver's & Workshop Manual

Welcome to **Metro Rush 99**, a WebGL2 open-world arcade city racer inspired by late-90s urban street racers. Tear across **Midtown** and **Chicago Loop**, tune 16 unlockable machines across four classes, outrun patrol cruisers, challenge street roamers head-to-head, or compete online with live leaderboards and non-solid ghosting.

---

## 1. Quick Start

1. **Drive immediately:** Use `W A S D` or `Arrow Keys` to accelerate, brake/reverse, and steer, plus `Space` for the handbrake.
2. **Switch camera & cockpit:** Press `C` to cycle between **Near Chase**, **Far Chase**, **Hood / Bumper**, and the functional **3D Cockpit** view (complete with animated steering wheel, dials, and wipers in rain). Press `Z` for wide-angle FOV and `U` to toggle the rear-view mirror.
3. **Open the menu (`Esc`, or Menu at the top right):** The city **Map** with every event beside it, events and time trials in **Events** (the city is chosen there too), cars and tuning in **Garage**, races and cops-and-robbers in **Online**, and graphics, sound, controls and this manual in **Settings**. The yellow **Drive** button takes you back. Alone, the city waits while you are in the menu; with others in the room it goes on and your car brakes to a stop by itself.
4. **Map & Fast Travel (`M`):** Open the map, press **Drop** and click any street, or go straight to an event in the list. There is no fast travel, car change or repair during an event or a police chase.
5. **Rewind Time (`X`):** Hold `X` (or the Rewind button on a touch screen) to scrub backward through up to 30 seconds of physics snapshots and resume cleanly from any moment.

---

## 2. Complete Controls Reference

All controls can be rebound in the menu under **Settings → Controls**, and analog gamepads, steering wheels, mouse-steering, or on-screen touch pedals are supported automatically.

### Driving & Gearbox

| Action | Default Key | Notes |
| :--- | :--- | :--- |
| Throttle / Accelerate | `W` / `ArrowUp` | Progressive power delivery scaled by drivetrain & engine load |
| Brake / Reverse | `S` / `ArrowDown` | Engages reverse once stopped in Automatic; brakes in Manual |
| Steer Left / Right | `A` / `ArrowLeft`, `D` / `ArrowRight` | Speed-sensitive counter-steer assist & wheel lock |
| Handbrake / Drift | `Space` | Locks rear axle to kick out the tail and trigger drift scoring |
| Gear Up / Down | `E` / `Q` | Manual shift (Stick Shift mode rewards rev-matched clean shifts) |
| Toggle Auto / Manual | `G` | Switches between 5-speed Automatic and Manual M1–M5 |
| Horn / Head-to-Head | `B` | Clears traffic ahead and triggers a Head-to-Head street challenge near an AI Roamer |
| Reset Car to Road | `R` | Places your chassis upright on the nearest road lane |

### Camera, HUD & World

| Action | Default Key | Notes |
| :--- | :--- | :--- |
| Cycle Camera View | `C` | Near Chase → Far Chase → Hood/Bumper → 3D Cockpit |
| Toggle Wide FOV | `Z` | Widens camera field of view for a sharper sense of speed |
| Rear-View Mirror | `U` | Toggles top-center rear mirror feed |
| Toggle Minimap | `Tab` | Shows/hides the 2D city radar (waypoints, cops, roamers, rivals) |
| Cycle Headlights | `H` | Auto (dusk/night/rain) → Force On → Off |
| 1999 Retro Mode | `V` | Toggles pixelated low-res 1999 software-style aesthetic |
| Distance Fog | `F` | Toggles linear atmospheric distance fog |
| Next Event | `J` | Goes to the next event of the city |
| Next Radio Station | `N` | Cycles Boulevard 92.3, Breakline 104.7, KRSH 99.1, Low Tide 88.4, or Off |
| Hold to Rewind | `X` | Scrubs backward through the circular physics snapshot buffer |
| Map / Fast Travel | `M` (or `Y`) | Opens the menu on the city map |
| Reset City Props | `T` | Snaps knocked-over street furniture back to home transforms |
| Menu | `Esc` | Map, Events, Garage, Online and Settings |

### Mobile & Touch Mode

On a phone or tablet the game is always in landscape: hold it sideways. Where the browser allows it, your first tap also goes to full screen.

The map and the menu are the two buttons at the top right. The bar over the steering has three switches: the next camera, the mirror and the small map. A street racer nearby shows as a pink card at the bottom center (on tablets at the top right): tap it to race. Turn the pedals on the screen on or off in the menu under **Settings → Controls**. They are left/right steering pads, progressive throttle/brake pedals, handbrake, manual up/down paddles (when in Manual transmission), rewind, and horn.

---

## 3. Game Modes & Progression

Complete events on **Easy**, **Normal** or **Hard** (chosen in **Events**; wins count the same on each) across **Midtown** and **Chicago Loop** to earn mission wins and unlock new machines in the Garage.

1. **Free Cruise:** Open-world exploration with full control over Time of Day, Weather, Traffic, and Police densities. Pull alongside wandering AI Roamers and tap the **Horn (`B`)** to trigger an impromptu **Head-to-Head** street sprint.
2. **Blitz Races:** Solo checkpoint sprint against the clock. Hit every checkpoint in order, the last one being the finish line, before time expires.
3. **Checkpoint Races:** Open-city point-to-point racing against AI rivals amidst active traffic, pedestrians, and pursuing police. Cut through alleys, parks, and freeway ramps to shave seconds.
4. **Circuit Races:** Multi-lap closed urban tracks cordoned off with rigid race barriers. Clean apexes and tire management decide podium finishes.
5. **Class Races:** Restricted events (*Compact Cup*, *Sport Circuit Trophy*, *Heavy Haul Derby*, *Oddball Sprint*) that swap you into the matching car class and pit you against class rivals.
6. **Delivery (Fragile Freight / Loop Glass Run):** Haul delicate cargo across town; every high-impulse wall or traffic impact multiplied by mission fragility cracks the load.
7. **Escape (Heat):** Start with active interceptor cruisers locked onto your bumper. Stay moving—dropping below threshold speed with a cruiser within 8 m for 3 seconds ends in a bust; break line-of-sight and outlast the escape timer to win.
8. **Stunt Show:** Link long jumps (air time) and sustained drifts inside the timer to stack a chain multiplier past the target stunt score.
9. **Tail the Courier:** Shadow a fast courier through city traffic while staying strictly inside the min/max distance band—lose them or crowd their bumper and the contract fails.
10. **Rampage (Street Sweep / Smash-Up):** Smash as many destructible street props (meters, mailboxes, cones, hydrants, barriers) as possible before time runs out.
11. **Time Trials & Ghosts:** Run any solo Blitz, Checkpoint, or Circuit race as a verified Time Trial. Server-replayed personal bests save verified times and spawn a translucent racing ghost on future attempts.
12. **Your Own Races:** `Events`, **Make a race**. Tap street corners on the map: the first is the start, the last the finish. Drag a point to move it, tap the start again (or press **Loop**) for a loop with laps. The road between the points is worked out for you. Your races stay on this device, can be changed and deleted, and have their own best time, but they count toward nothing in the garage and have no leaderboard.
13. **Online Races & Cops and Robbers:** Join open city lobbies (`midtown-open`, `chicago-open`) or custom rooms to run multiplayer races or **Cops & Robbers**, where one robber gets a 5-second head start and tries to survive 3 minutes while cops coordinate a 3-second pin under 40 km/h.

**Replays:** Press **Replay** after an event, or **Watch replay** in `Events`, and choose the car, camera and speed. After a long drive it shows the last 10 minutes. **Keep** saves it on this device (up to 30), **Share** sends it as a file. Kept replays, and files from friends, are under `Events`, **Replays**.

---

## 4. Complete Vehicle Roster (16 Vehicles)

All players start with **7 unlocked cars** across four classes (**Compact**, **Sport**, **Heavy**, **Special**). Winning listed events unlocks the remaining **9 machines** globally across cities.

| Vehicle | Class | Drive | Top Speed | Mass | Unlock | Signature Role & Traits |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Pip 600** | Compact | FWD | 144 km/h | 780 kg | Starter | Tiny city microcar; darts effortlessly through tight gaps. |
| **Buggy '98** | Compact | FWD | 158 km/h | 1,080 kg | Starter | Nimble compact hatchback with tight alley turning radius. |
| **Lumen Estate** | Compact | FWD | 169 km/h | 1,380 kg | Starter | Steady FWD family wagon with soft, forgiving suspension. |
| **Kestrel GT** | Sport | RWD | 198 km/h | 1,420 kg | Starter | Balanced 1999 muscle coupe with twin stripes and crisp drift control. |
| **Marquis Coupe** | Special | FWD | 176 km/h | 1,820 kg | Starter | Heavy FWD luxury coupe with deep suspension roll in bends. |
| **Bison HD** | Heavy | AWD | 169 km/h | 2,600 kg | Starter | Heavy-duty AWD pickup that shrugs off civilian collisions. |
| **Apex Roadster** | Sport | RWD | 227 km/h | 950 kg | Starter | Featherweight trackster; blazing top speed, very fragile bodywork. |
| **Metro Titan Bus** | Heavy | RWD | 130 km/h | 7,800 kg | 1 Win | Massive transit coach that plows roadblocks aside on impact. |
| **Parcel Van 35** | Heavy | RWD | 151 km/h | 2,900 kg | 1 Win | Tall RWD delivery van with heavy mass and dramatic body roll. |
| **Strata RS** | Sport | AWD | 202 km/h | 1,240 kg | 2 Wins | Rally hatch with 50% off-road grass grip and roof light pod. |
| **Interceptor GT** | Special | AWD | 209 km/h | 1,680 kg | 2 Wins | Pursuit cruiser; **police AI ignore you** and traffic yields to sirens. |
| **Dune Runner** | Special | AWD | 173 km/h | 880 kg | 2 Wins | Light desert buggy with 95% off-road grass traction. |
| **Rumbler '68** | Sport | RWD | 212 km/h | 1,500 kg | 2 Wins | Late-60s classic fastback; big torque, loose rear tail. |
| **Hauler C120** | Heavy | RWD | 144 km/h | 9,200 kg | 3 Wins | 9.2-ton semi tractor with supreme mass-ratio momentum and armor. |
| **Vortex GT1** | Sport | RWD | 259 km/h | 1,050 kg | 3 Wins | Le Mans endurance prototype; fastest car in town, lowest durability. |
| **Comet EV** | Special | AWD | 216 km/h | 1,260 kg | 4 Wins | 1999 electric concept with instant AWD torque and silent whirr. |

---

## 5. Physics, Damage & Garage Tuning

- **180–240 Hz Sub-Stepped Raycast Chassis:** Four independent wheel raycasts resolve spring compression, damper velocity, camber/toe stance, slip ratio, and lateral grip at high sub-step precision so curb strikes and landings remain crisp at 250+ km/h.
- **Cross-System Surface IDs:** Every wheel queries whether it touches **Asphalt**, **Sidewalk**, **Grass**, **Cobblestone**, **Metal Bridge**, **Gravel**, or **Water**. Each surface feeds physics friction/rolling drag, tire/splash/dirt particles, and surface-matched audio layers simultaneously. Weather (**Rain** / **Snow**) dynamically reduces grip and lowers surface roughness.
- **Mass-Ratio Collisions & Deformation:** Impulse exchange depends directly on relative mass—driving the **Hauler C120** or **Metro Titan Bus** sends sedans spinning while preserving momentum, whereas grazing a wall in the **Vortex GT1** compresses its 5-zone chassis mesh (Front, Rear, Left, Right, Roof) and can detach bumpers, hood, or spoiler.
- **Stick Shift & Engine Heat:** In Manual (`G`), pushing deep past redline spikes **Engine Heat** and risks **Over-Rev** wear. Hitting shift points cleanly earns **Clean Shift** streaks.
- **Garage Upgrades & Pro Tuning:** Swap Paint & Metallic Flake finish, Rim Finish/Spokes, Racing Stripes, Engine/Suspension/Tire/Turbo upgrade tiers, plus fine sliders for **Gear Ratio**, **Suspension Stiffness**, **Ride Height**, **Drift Grip Bias**, and **Brake Balance**. Switching cars triggers a seamless staged garage swap with instant ground settling.

---

## 6. Cities, Traffic Bubbles & AI Systems

- **Cities:**
  - **Midtown:** Downtown canyon streets, multi-level freeway decks, urban plazas, park shortcuts, and harbor water edges.
  - **Chicago Loop:** Wacker Drive, Grant Park ramps, Loop elevated `'L'` Train overhead corridors, and animated bascule drawbridges over the Chicago River (which act as jump ramps when opening and impassable gaps when raised).
- **Concentric Traffic Bubble:** Civilian traffic follows directed road-network splines (respecting lane offsets, posted edge speed limits, intersection signals, arterial right-of-way, and freeway merges) inside a velocity-biased simulation bubble around your car. Spawn/despawn checks enforce camera-frustum and building line-of-sight occlusion so vehicles never pop in mid-screen. Traffic runs lightweight kinematic steering until you strike a car, when it promotes seamlessly to a pooled rigid-body `RaycastVehicle`.
- **AI Roamers:** 4–12 named free-roam street drivers cruise the city in player-roster vehicles with distinct personalities (`aggression`, `corneringLine`, `topSpeedFactor`). Approach one in Cruise and press **`B` (Horn)** or click **Challenge** to start an instant point-to-point **Head-to-Head** race.
- **ESRB "E" Pedestrian Rule:** Pedestrians patrol sidewalks and crosswalks and automatically trigger evasive dives/leaps when vehicles approach—never collisions or ragdolls.

---

## 7. Graphics, Audio & Radio

- **Modern WebGL2 PBR Pipeline:** Per-pixel PCF directional sun shadows, dynamic headlights/taillights/police lightbars (`16` active scene lights), clearcoat + metallic-flake car paint, transmissive glass, thermal glowing brake discs under hard braking, live road wetness/snow uniforms, and bloom/vignette/FXAA post-processing.
- **Quality & Retro Toggle:** Choose **Low (1999 Retro)**, **Medium**, or **High** in the **World** tab, or toggle **1999 Mode (`V`)** anytime for crisp software-era pixels, blob shadows, and classic linear distance fog.
- **Announcer:** Comments on your races, crashes, jumps and police chases with your device's own voice. A device without an English voice stays silent. Turn it down or off with its slider (`Settings`, `Sound`).
- **Mixer & Procedural Radio:** Sliders for **Master**, **Engines**, **Effects**, **Sirens**, **Interface**, **Radio**, and **Announcer** (`Settings`, `Sound`). Spatialized Web Audio synthesis simulates engine load/exhaust crackle, wheel slip squeal/gravel/water wade, and four live multi-track procedural radio stations (**Boulevard 92.3**, **Breakline 104.7**, **KRSH 99.1**, **Low Tide 88.4**) whose intensity responds to your speed and police chases.

---

## 8. Multiplayer, Spatial Relevancy & Non-Solid Ghosting

- **Local Bubble Relevancy:** On busy servers, the multiplayer hub filters state broadcasts per driver to the **nearest 8–12 peers** inside your spatial bubble (plus all active race/pursuit competitors), preventing bandwidth congestion while maintaining smooth 60+ FPS interpolation/extrapolation.
- **Non-Solid Ghost Transitions:** Drivers entering/exiting a spatial bubble or race transition phase, turn **semi-transparent (`ghosted`)** with collision impulses disabled so high-speed traffic never suffers phantom crashes.

---

## 9. Level Editor & Asset Workshop

- **In-Browser Level Editor:** Open `/editor/` (available in dev builds and via the PWA **Level Editor** app shortcut) for 2D Plan + Split + 3D Orbit preview editing, road spline & elevation authoring, area painting, entity gizmos, and OpenStreetMap (`.osm` / Overpass) city importing.
- **Asset Cook & Content CLI:**
  - `bun run content:build` — Validates JSON schemas and regenerates bundled game content.
  - `bun run assets:cook` — Runs the modular asset cook pipeline across vehicle/prop descriptors into optimized GLB/JSON manifests.
  - `bun run osm:import <file> --id <city>` — Converts an OpenStreetMap extract into a playable Metro Rush 99 city pack.
