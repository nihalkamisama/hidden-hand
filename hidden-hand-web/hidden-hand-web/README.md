# Hidden Hand

A 3 to 5 player online bluffing card game. Everyone holds the same picture card except one player, the imposter, who holds nothing and cannot see the deck. Ten hands, a live scoreboard, highest score wins.

## Run it on your computer

Needs Node 18 or newer. There are no packages to install.

```
npm start
```

Open http://localhost:3000. Click "Play now with bots" to try a match alone, or "Host a room" and share the invite link with friends on the same network.

## Why a server

In the Claude page version, the card and the deck sit in shared storage, so a determined imposter could look them up. Here the server keeps every secret. It sends each player only their own view:

- Crew receive the category, the ten cards and which one is theirs.
- The imposter receives none of it. The page shows ten blank tiles, and a caught imposter has to type the card name from the clues.
- Nobody receives the imposter's identity until the vote is resolved.

`node test.js A` plays ten hands over real connections and fails if any imposter view contains the card, the category or a card name.

## Putting it online

Nothing here is deployed. When you want it live, any host that runs a long-lived Node process will do (Render, Railway, Fly.io, a small VPS). It needs persistent connections, so serverless platforms that kill idle requests are a poor fit.

1. Upload this folder.
2. Start command: `npm start`
3. The host sets `PORT` for you.

Rooms live in the server's memory and are cleared after two hours with nobody connected. A restart ends active games.

## Rules

- Two clue rounds, one word each. You cannot say your card's name, and a word can be used once per hand.
- Everyone votes for who holds no card. A tie means nobody is caught.
- A caught imposter gets one typed guess at the card. Small typos are forgiven.
- Everyone is imposter about equally often across the ten hands.

Points: spot the imposter +3. Crew win +1 each. Imposter escapes +4. Imposter steals the card +3. Imposter fools a voter +1 each. Most points wins; ties go to the most correct votes.

Timers keep a stalled player from freezing the table: 45 seconds per clue, 60 to vote, 40 to guess, 25 between hands. They can be changed with the `CLUE_MS`, `VOTE_MS`, `GUESS_MS` and `RESULT_MS` environment variables.
