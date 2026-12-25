// The ways to play. One table read by server, client and menu; every number that sets a mode's pace is here.
//   teams  two sides, no friendly fire      limit  points that end the round     time   seconds a round lasts      size  players the bots fill up to
//   respawn / shield  seconds down / safe   heal   share of full health a kill gives back at once                  pace  running speed
//   near   metres to the closest opponent a spawn aims for (nobody sees it): close enough that a walk back into the fight takes seconds
//   stay   seconds until the zone moves                  take / clear / fade   seconds alone in the zone to own it, to break the others' hold, for progress nobody works on to be gone   pull   how much faster with 1, 2, 3 people
//   cls    everyone plays this class        sure   weapons whose every hit kills
//   traffic  the bus line and the cars drive (sim/traffic.js), on maps that have streets for them
//   once   one life a round (server/bomb.js); limit rounds win the match, time is one round, sides swap after `half` rounds, no health on a kill and none by itself (regen 0)
//   freeze / after   seconds at the bases before a round, and after its decision        plant / defuse / fuse   seconds to hold the use key, and until it goes off        ring   metres around a site's middle
//   blast  metres within which the explosion always kills, and where it ends
//   wounds full: limping, a ruined arm, bleeding, limbs lost alive, until the next life (or a medkit, which eases them); light: a short limp and a shaky hand; nothing: none (sim/wounds.js)
//   down   somebody hit without a deadly wound goes down at times instead of dying (server/downs.js); null switches it off. share: how often; over: at most so much damage beyond the last health;
//          hp: health while down; bleed: seconds until dead; help: seconds a team mate holds the use key; reach: metres; back: health on getting up; come: metres from which bots come to help
const DOWNED = { share: 0.4, over: 30, hp: 40, bleed: 14, help: 2.6, reach: 1.7, back: 50, come: 18 }
export const MODES = {
  ffa: { name: 'Deathmatch', short: 'Everyone for themselves', text: 'No teams. Every kill refills your health.', unit: 'kills', goal: n => `First to ${n} kills`,
    traffic: true, limit: 30, time: 300, size: 8, respawn: 1.2, shield: 1, heal: 1, near: [16, 32], wounds: 'light', pace: 1 },
  tdm: { name: 'Team Deathmatch', short: 'Blue against red', text: 'Your side adds up its kills. You come back next to teammates.', unit: 'kills', goal: n => `First team to ${n} kills`, teams: true,
    traffic: true, limit: 50, time: 420, size: 8, respawn: 2, shield: 1, heal: 1, down: DOWNED, near: [24, 42], wounds: 'light', pace: 0.97 },
  zone: { name: 'Control', short: 'Take the zone and keep it', text: 'Hold the zone for 5 seconds without an opponent in it and it is yours: a point a second, even after you leave, until they take it back. It moves every minute.', unit: 'points', goal: n => `First team to ${n} points`, teams: true,
    traffic: true, limit: 120, time: 420, size: 8, respawn: 2.5, shield: 1, heal: 1, down: DOWNED, near: [22, 40], wounds: 'light', pace: 0.95, radius: 5.5, stay: 60, take: 5, clear: 3, fade: 6, pull: [1, 1.5, 1.8] },
  flag: { name: 'Flag Run', short: 'Take theirs, guard yours', text: 'Carry their flag to your base while yours is home. Touch your dropped flag to send it back.', unit: 'flags', goal: n => `First team to ${n} flags`, teams: true,
    traffic: true, limit: 3, time: 480, size: 8, respawn: 3, shield: 1, heal: 1, down: DOWNED, near: [22, 46], wounds: 'light', pace: 1, carry: 0.88, lost: 15 },
  climb: { name: 'Gun Climb', short: 'A new gun every two kills', text: 'All eight guns in order, two kills each. A knife kill throws its victim back one gun.', unit: 'kills', goal: n => `First through all ${n / 2} guns`,
    limit: 16, time: 420, size: 8, respawn: 1, shield: 0.8, heal: 1, near: [12, 26], wounds: 'light', pace: 1, ladder: ['vanguard', 'rush', 'pulse', 'breacher', 'talon', 'drift', 'bulwark', 'needle'], each: 2 },
  royale: { name: 'Battle Royale', short: 'Jump out, find guns, be the last one', text: 'Everybody jumps from a helicopter with nothing but a knife. Guns, ammunition, plates and medicine lie in the town. The zone closes in, one life, one winner.', unit: 'left', goal: () => 'Last one standing wins',
    limit: 1, time: 600, size: 30, max: 30, respawn: 0, shield: 0, heal: 0, regen: 0, down: { ...DOWNED, share: 0.75, bleed: 25, help: 4, come: 40 }, near: [24, 48], wounds: 'full', pace: 1, cls: 'soldier', royale: true, cars: 16, maps: ['stadt', 'ludwigsburg'], pause: 14, linger: 25, grace: 26 },
  bomb: { name: 'Plant the Bomb', short: 'Plant it or stop it, one life', text: 'One side takes the bomb to A or B, the other keeps it from going off. One life a round, wounds stay. Every round moves to another part of the map, sides swap after 5 rounds.', unit: 'rounds', goal: n => `First team to ${n} rounds`, teams: true,
    limit: 6, half: 5, time: 115, size: 8, respawn: 2, shield: 0, heal: 0, regen: 0, down: { ...DOWNED, share: 0.35, bleed: 18, help: 3, come: 12 }, near: [24, 48], wounds: 'full', pace: 0.95, once: true, freeze: 6, after: 6, plant: 3.2, defuse: 10, idle: 15, fuse: 40, ring: 4.5, reach: 1.7, blast: [10, 19] },
  hunt: { name: 'Prop Hunt', short: 'Hide as an object, or find them', text: 'One soldier hunts, all others are objects. Look at anything and become it, then keep still. Whoever is found hunts too.', unit: 'points', goal: n => `${n} rounds, most points win`,
    limit: 6, time: 150, hide: 25, after: 7, size: 8, max: 14, respawn: 0, shield: 0, heal: 0, regen: 0, near: [24, 48], pace: 1, pause: 12, cls: 'vanguard', hunt: true, maps: ['switchyard'] },
  hold: { name: 'Hold', short: 'Push the front through the town', text: 'A war of 150 for the whole town. The front moves where people push it: be where your side is thin, or where theirs is. Strongholds make the ground behind them hard to take. Come back near the front, or by helicopter and parachute behind their lines; escort convoys or stop theirs. Take their headquarters to win.', unit: '% of the town', goal: () => 'Push the front to their headquarters', teams: true,
    limit: 101, time: 1200, size: 150, max: 150, respawn: 20, shield: 1.5, heal: 0, down: DOWNED, near: [24, 48], wounds: 'light', pace: 0.97, pause: 14, hold: true, maps: ['ludwigsburg'] },
  imposter: { name: 'Imposter', short: 'Do the missions, find the traitor', text: 'No guns. The crew does its jobs around the station while one to three imposters among them kill in secret. Report bodies, press the button, talk it over and vote somebody out.', unit: 'missions', goal: () => 'Missions or votes decide',
    limit: 1, time: 36000, size: 8, max: 12, respawn: 0, shield: 0, heal: 0, regen: 0, near: [4, 40], pace: 1, pause: 15, cls: 'vanguard', imposter: true, maps: ['ludwigsburg'] },
  story: { name: 'Story', short: 'The Long Minute, for one or two', text: 'Thirteen missions under and above the station. Two of the night watch, a hill that moves, and a man who is right. The second place is played by the computer until a friend takes it.', unit: '', goal: () => 'Two of the night watch, thirteen missions', teams: true,
    limit: 1, time: 36000, size: 2, max: 2, respawn: 8, shield: 1, heal: 0, regen: 16, calm: 5, down: { share: 1, over: 999, hp: 70, bleed: 32, help: 2.6, reach: 1.8, back: 60, come: 60 }, near: [4, 40], pace: 1, pause: 15, grace: 120, story: true, maps: ['stuttgart'] },
}
export const MODELIST = Object.keys(MODES)
for (const k of MODELIST) MODES[k].id = k
// not every map has every mode: the two towns play the battle royale in place of Gun Climb. modeOn: what an old link or setting leads to there
MODES.climb.not = ['stadt', 'ludwigsburg', 'stuttgart', 'london']; MODES.bomb.not = ['switchyard']; MODES.zone.not = ['ludwigsburg']; MODES.tdm.not = ['ludwigsburg']          // Switchyard plays Prop Hunt in place of the bomb, Ludwigsburg Imposter in place of Control
export const plays = (map, k) => !!MODES[k] && !(MODES[k].maps && !MODES[k].maps.includes(map)) && !MODES[k].not?.includes(map)
export const modesOn = map => MODELIST.filter(k => plays(map, k))
export const modeOn = (map, k) => plays(map, k = modeOf(k)?.id) ? k : k === 'climb' && plays(map, 'royale') ? 'royale' : k === 'bomb' && plays(map, 'hunt') ? 'hunt' : k === 'hunt' && plays(map, 'bomb') ? 'bomb' : k === 'tdm' && plays(map, 'hold') ? 'hold' : k === 'hold' && plays(map, 'tdm') ? 'tdm' : k === 'zone' && plays(map, 'imposter') ? 'imposter' : k === 'imposter' && plays(map, 'zone') ? 'zone' : 'ffa'
export const modeOf = id => MODES[id === 'one' ? 'bomb' : id]           // One Shot gave way to Bomb: old settings and links lead there
export const FLAG = { reach: 1.7, high: 2.2 }                      // how close a flag has to be to be taken, brought back or handed in
