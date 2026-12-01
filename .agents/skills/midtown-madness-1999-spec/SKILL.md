---
name: midtown-madness-1999-spec
description: >-
  Technical, gameplay, physics, AI, and 1999 retro graphics specification inspired
  by Midtown Madness (1999). Use when designing, extending, or auditing Metro
  Rush 99 vehicles, arcade-sim driving physics, city streaming/drawbridges,
  traffic/police/rival/pedestrian AI, race modes, 1999 WebGL2 rendering, or HUD
  and camera systems.
---

# Midtown Madness (1999) Reference Skill

This skill provides the ground-truth architectural, gameplay, AI, and 1999-era
graphics specification for **Metro Rush 99**, adapted from Angel Studios'
*Midtown Madness* (1999).

> [!IMPORTANT]
> Read [the full specification](references/midtown-madness-1999-specification.md)
> whenever modifying vehicle physics, city landmarks/drawbridges, AI systems,
> game modes, rendering passes, or HUD/camera behavior.
>
> **Original IP Rule:** Apply the mechanics, mass ratios, rendering techniques,
> and UX patterns from the specification using **100% original IP** names for
> Metro Rush 99 vehicles, streets, and landmarks (never copy copyrighted car
> brands or trademarks into shipped code or UI).

## Core Implementation Directives

1. **Prioritize Open-City Routing**
   - Never add invisible walls blocking alleys, parks, plazas, or shortcuts in
     Cruise, Blitz, or Checkpoint modes.
   - Only use physical corner/perimeter race barriers in **Circuit** mode to
     frame the closed track loop.

2. **Enforce the ESRB "E" Pedestrian Rule**
   - Pedestrians must proactively detect approaching vehicles within their
     safety radius and trigger an evasive dive/leap animation perpendicular and
     away from the vehicle.
   - Never implement pedestrian impact damage, ragdoll gore, or lethal hits.

3. **Respect Mass Ratios & Drivetrain Feel**
   - Collision impulses must scale realistically by inverse mass (`1 / m`):
     heavy vehicles (Bus ~7.8t, Semi Hauler ~9.2t) plow sedans aside while
     featherweight cars (Roadster ~950kg) bounce sharply and take heavier
     damage.
   - Maintain distinct `FWD`, `RWD`, and `AWD` handling, Automatic/Manual
     gearboxes, surface friction (`asphalt`, `sidewalk`, `grass`, `water`), and
     weather grip scaling (`clear`, `cloudy`, `rain`, `snow`).

4. **Maintain 1999 Visual Authenticity**
   - Favor low-poly faceted geometry, nearest-neighbor/retro texture sampling,
     per-vertex Gouraud directional + hemisphere lighting, dynamic nighttime
     headlight vertex cones, linear distance fog, projected planar blob shadows,
     fake spherical chrome/gloss reflection passes, and particle smoke/sparks
     over modern PBR pipelines.

5. **Police, Rivals, and World Dynamics**
   - Patrol cruisers pursue speeding or colliding players—except when the
     player drives the police interceptor variant (`interceptor_gt`), which
     cruisers ignore.
   - Preserve dynamic waterfront drawbridges (usable as stunt ramps when
     partially raised) and the elevated `'L'` transit viaduct with animated
     trains.

## Reference Index

- **[Full Technical, Gameplay & Graphics Specification](references/midtown-madness-1999-specification.md)**:
  Complete reference covering DirectX 6.1 lineage, `.ar`/`.bms`/`.tex` asset
  concepts, spatial partitioning, 4 times of day & 4 weather states, vehicle
  damage, core game modes, vehicle roster profiles, AI systems, HUD, and 4
  camera views (including 3D Cockpit view).
