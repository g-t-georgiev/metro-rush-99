# AI Agent System Specification: *Midtown Madness* (1999)

> **Purpose of Document:** This specification provides an accurate, source-grounded technical, gameplay, and graphics blueprint of **Midtown Madness** (also known as *Midtown Madness: Chicago Edition*), developed by **Angel Studios** and published by **Microsoft** in May 1999. Use this document as a ground-truth reference for recreating, simulating, analyzing, or modding the game's architecture, mechanics, and visual presentation.

---

## 1. Metadata & Historical Context

| Attribute | Specification |
| :--- | :--- |
| **Title** | *Midtown Madness* (*Midtown Madness: Chicago Edition*) |
| **Developer** | Angel Studios (later Rockstar San Diego) |
| **Publisher** | Microsoft |
| **Release Date** | April 30 / May 1999 (Demo: April/May 1999) |
| **Platform** | Microsoft Windows (Windows 95 / Windows 98) |
| **Genre** | Open-World Arcade Racing / Vehicular Sandbox |
| **Engine Lineage** | Proprietary Angel Studios C++ Engine (direct precursor to the Angel Game Engine / AGE used in *Midtown Madness 2* and *Midnight Club*, later evolving into Rockstar's RAGE) |
| **Minimum Hardware (1999)** | Intel Pentium 166 MHz (200 MHz MMX recommended), 16–32 MB RAM, DirectDraw/Direct3D compatible GPU (or Software Rasterizer), 300–400 MB HDD, DirectSound-compatible audio |

---

## 2. Technical Architecture

### 2.1 Core APIs & Subsystems (DirectX 6.1)
The game is built natively on **Microsoft DirectX 6.1** (Win32 / x86 C++):
* **Graphics (`Direct3D` / `DirectDraw`):** Uses `IDirect3D3` / `IDirect3DDevice3` interfaces. On first launch, the executable performs a hardware probe (`EnumDevices`) across three 640×480 test windows to select between **Direct3D HAL** (hardware acceleration) and software fallbacks (**MMX Emulation**, **RGB Emulation**, **Ramp Emulation**).
* **Input (`DirectInput`):** Supports Keyboard, Mouse (absolute-axis mode for menus; optional steering/throttle/brake via mouse X-axis and LMB/RMB), and Joysticks/Steering Wheels with **Force Feedback** support (collision jolts, road rumble, surface transitions).
* **Audio (`DirectSound` / `DirectSound3D`):** 3D positional audio with Doppler effect, engine RPM pitch-shifting, tire screech, surface-specific collision foley, ambient city audio (sirens, horns, 'L' train rumble, pedestrian shouts), and hardware acceleration support (EAX / A3D).
* **Networking (`DirectPlay`):** Supports up to 8 players over LAN (IPX/TCP-IP), Internet (originally via **MSN Gaming Zone**), Modem, or Serial Cable.

### 2.2 Asset Packaging & File Formats
* **Archive Container (`.ar`):** Game assets are stored in `.ar` files (e.g., `midtown.ar`), which are standard **ZIP archives** with a renamed extension. This architecture allowed easy community modding—drop-in `.ar` files override or extend base assets.
* **Common Internal Formats:**
  * `.bms` — Binary Mesh files (3D geometry for vehicles, city blocks, and props).
  * `.tex` — Custom mipmapped texture format (palettized 8-bit and 16-bit RGB/RGBA textures).
  * `.mtx` — Material and transformation matrix definitions.
  * `.veh` / `.dat` — Vehicle physics, suspension, drivetrain, and tuning parameters.
  * `.wav` — Sound effects and announcer voice lines.
* **Registry & Config:** Stores configuration under `HKLM\Software\Microsoft\Microsoft Games\Midtown Madness\1.0` (capable of running portable/without registry keys in stripped environments).

### 2.3 World Streaming & Spatial Partitioning
* **City Representation:** Chicago is divided into discrete spatial cells/blocks with aggressive frustum culling and distance-based **Level of Detail (LOD)** switching.
* **Dynamic Drawbridges:** Specific bridges over the Chicago River operate on a timed state machine, raising and lowering dynamically—creating jump ramps when partially open and impassable gaps when fully raised.
* **Collision Geometry:** Simplified bounding volumes (OBBs/AABBs and convex hulls) for buildings, vehicles, and props, separated from high-detail visual meshes.

---

## 3. Graphics & Rendering Pipeline

### 3.1 Rendering Modes & Resolution
* **Hardware Path (Direct3D HAL):** Supports 16-bit color (`RGB565` / `ARGB4444`), bilinear texture filtering, perspective-correct texture mapping, alpha blending, and hardware Z-buffering.
* **Software Path:** Custom scanline software rasterizer (MMX-optimized) allowing playable framerates on 1999-era CPUs without a 3D accelerator, sacrificing bilinear filtering, transparency quality, and draw distance.
* **Resolutions:** Configurable from `320×240` and `640×480` up to `1024×768`+ depending on GPU VRAM (2 MB to 16 MB+).

### 3.2 Visual Features & Lighting
* **Vertex Lighting & Lightmaps:** Static city geometry uses pre-baked lighting combined with dynamic vertex lighting for vehicle headlights, brake lights, police lightbars, and streetlights at night.
* **Environment Reflections:** Fake spherical environment mapping (chrome/gloss pass) applied to vehicle bodies to simulate metallic paint and glass reflections.
* **Fog & Draw Distance:** Linear distance fog (`D3DRENDERSTATE_FOGENABLE`) blends distant city blocks into the skybox to mask pop-in and maintain frame rate.
* **Skybox & Atmospheric States:**
  * **4 Times of Day:** Morning (Sunrise), Noon (Afternoon), Evening (Sunset), Night.
  * **4 Weather States:** Clear (Sunny), Cloudy, Rain, Snow.
  * Weather dynamically swaps skybox textures, adjusts ambient/directional light colors, alters fog density, and spawns screen-space/world-space precipitation particles (rain streaks, snowflakes) with windshield/ground splash effects.
* **Shadows:** Projected dark planar/blob shadows beneath vehicles and dynamic objects.
* **Particle Systems:** Exhaust smoke, engine damage smoke (white → gray → thick black fire/smoke as health drops), tire skid marks, dirt/grass kick-up, water splashes, and collision sparks.

### 3.3 Vehicle Visual Damage
* **Mesh Deformation:** Real-time vertex displacement on the vehicle's `.bms` mesh upon impact, localized to the collision quadrant (front, rear, left, right).
* **Component States:** Headlights/taillights can break, windows can crack/shatter, and heavy damage triggers persistent hood smoke.

---

## 4. Gameplay Systems & Mechanics

### 4.1 Core Game Modes
1. **Cruise (Free Roam):** Open-ended exploration of Chicago with no timer or objectives. Players can customize Time of Day, Weather, Traffic Density, Police Density, and Pedestrian Density.
2. **Blitz Races:** Solo checkpoint time-attack. Players must pass through 3 checkpoints (in any order or specified sequence) and reach the finish line before the timer expires.
3. **Circuit Races:** Traditional lap-based races against AI opponents. Non-race streets are cordoned off with rigid race barriers to form closed urban tracks.
4. **Checkpoint Races:** Open-city point-to-point races against AI opponents with active civilian traffic, pedestrians, and pursuing police cars. Players choose their own route between checkpoints.
5. **Cops and Robbers (Multiplayer Only):** Team-based Capture-the-Flag variant. Two teams compete to steal a cache of gold from the map/opposing team and return it to their designated hideout.

### 4.2 Progression & Difficulty
* **Difficulty Tiers:** **Amateur** and **Professional**. Higher difficulty increases AI rubber-banding/aggression, tightens Blitz timers, increases police hostility, and raises vehicle damage sensitivity.
* **Unlock Structure:** Completing races (typically placing in the top 3) unlocks subsequent races, new paint jobs, and 5 locked vehicles.

### 4.3 Vehicle Roster (10 Playable Vehicles)

#### Starter Vehicles (Unlocked Immediately)
| Vehicle | Drivetrain | Handling & Role Profile |
| :--- | :--- | :--- |
| **1998 Volkswagen New Beetle** | FWD | Balanced starter compact; noticeable understeer; moderate top speed and durability. |
| **Cadillac Eldorado Touring Coupe** | FWD | Heavy luxury coupe; decent acceleration, low top speed, high body roll in tight corners. |
| **Ford F-350 Super Duty** | RWD/4WD | Heavy pickup truck; high mass and durability, slower acceleration, stable cornering. |
| **1999 Ford Mustang GT** | RWD | All-rounder muscle car; strong top speed, acceleration, and forgiving handling. |
| **Panoz Roadster** | RWD | Lightweight sports car (rendered with hardtop); highest starter speed/acceleration, twitchy oversteer, **lowest durability** in the game. |

#### Unlockable Vehicles
| Vehicle | Unlock Requirement | Handling & Role Profile |
| :--- | :--- | :--- |
| **City Bus** | Place top 3 in any 2 races | Massive weight and extreme durability; slow acceleration/top speed; ideal for smashing roadblocks. |
| **Ford Mustang Cruiser** | Complete 6 Checkpoint races | Tuned police interceptor variant of the Mustang GT; faster acceleration/top speed; **police AI ignores the player** while driving it. |
| **1968 Ford Mustang Fastback** | Complete 5 Circuit races | Classic 4-speed muscle car (homage to *Bullitt*); high power, loose rear-end handling. |
| **Panoz GTR-1** | Complete all Circuit & Checkpoint races (varies by difficulty) | Le Mans GT1 race car; fastest vehicle in the game; extreme acceleration, low ground clearance, fragile chassis. |
| **Freightliner Century Class C120** | Complete all Blitz races | Semi-truck cab; immense momentum and ramming power; wide turning radius and heavy understeer. |

### 4.4 Physics & Driving Model
* **Arcade-Sim Hybrid:** Features 4-wheel independent suspension simulation, chassis pitch/roll under braking and cornering, weight transfer, and distinct FWD vs. RWD handling characteristics.
* **Transmission:** Supports **Automatic** and **Manual** gearboxes (manual allows better rev-matching and higher top-end efficiency on vehicles like the Panoz Roadster).
* **Surface Friction:** Road traction dynamically adjusts based on surface type (asphalt, cobblestone, grass/parks, sidewalks) and weather (rain reduces grip; snow significantly increases sliding and braking distance).
* **Damage System:** Vehicles have a finite health pool. Excessive collisions disable the vehicle:
  * In **Blitz / Checkpoint:** Vehicle disablement causes immediate race failure.
  * In **Circuit / Cruise:** Vehicle is temporarily disabled for several seconds before auto-repairing/respawning.

### 4.5 AI Systems
* **Civilian Traffic AI:** Follows lane splines, stops at red traffic lights, yields at intersections, and honks/swerves when obstructed.
* **Police AI:** Patrols city streets; pursues the player upon witnessing speeding or collisions. Uses aggressive ramming and roadblock tactics.
* **Rival Racer AI:** Navigates dynamic waypoints between checkpoints; capable of taking alternate routes and using shortcuts.
* **Pedestrian AI:** Walks along sidewalks and crosswalks. **Crucial Design Constraint:** Pedestrians are coded to **always dive/leap out of the way** of approaching vehicles; they cannot be run over or killed (maintaining an ESRB "E for Everyone" rating).

### 4.6 World Environment: Chicago
* **Landmarks Modeled:** Sears Tower (Willis Tower), John Hancock Center, Wrigley Field, Soldier Field, Navy Pier, Grant Park, Lincoln Park, Michigan Avenue, Lake Shore Drive, Lower Wacker Drive (underground multi-level roadway), Chicago River (with animated bascule drawbridges), and the elevated **'L' Train** (animated trains running on overhead tracks).
* **Interactive Props:** Destructible street furniture—parking meters, mailboxes, trash cans, streetlamps, traffic lights, benches, and glass barriers—fly off with rigid-body physics when struck. Trees and buildings remain solid/indestructible.

---

## 5. User Interface & Camera Systems

* **HUD Elements:** Speedometer (MPH/KPH), tachometer with gear indicator, vehicle damage bar, race timer/position, directional overhead 3D arrow pointing to the next checkpoint, and a toggleable **2D Mini-Map** (`Tab`) showing roads, checkpoints, rivals, and police.
* **Camera Views (`C` key):**
  1. Chase Cam (Near)
  2. Chase Cam (Far)
  3. Bumper / Hood Cam
  4. **3D Cockpit / Dashboard View** (rendered with functional steering wheel, speedometer, and windshield wipers/rain effects per vehicle)
  5. Toggleable Wide-Angle FOV (`W` key) and Rear-View Mirror.

---

## 6. AI Agent Implementation Directives

When using this specification to generate code, design documents, or simulations for *Midtown Madness* (1999), adhere to the following constraints:
1. **Prioritize Open-City Routing:** Never force linear invisible walls in Checkpoint, Blitz, or Cruise modes; allow players and AI to cut through parks, alleys, and Lower Wacker Drive.
2. **Enforce the E-Rating Pedestrian Rule:** Pedestrians must always trigger an evasive dive animation when a vehicle enters their proximity radius—never implement ragdoll gore or pedestrian collisions.
3. **Respect Mass Ratios:** Collision impulses must heavily favor mass (e.g., Freightliner/City Bus pushes sedans effortlessly, while a Panoz Roadster bounces off and takes severe damage).
4. **Maintain 1999 Visual Authenticity:** If recreating the aesthetic, target low-poly boxy geometry, 16-bit texture palettes, vertex-lit night scenes, linear distance fog, and spherical chrome reflection passes rather than modern PBR shaders.
