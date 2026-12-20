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

## Play with friends tonight (no hosting)

Run the game on your own computer and share a temporary public link.

1. `npm start`
2. In a second terminal, install Cloudflare's free tunnel tool (`cloudflared`) and run:
   `cloudflared tunnel --url http://localhost:3000`
3. It prints an address ending in `trycloudflare.com`. Send that to your friends.

The link works while your computer and both terminals stay on. Friends on the same Wi-Fi can also use `http://YOUR-COMPUTER-IP:3000`.

## Putting it online for good (Render, free plan)

1. Create a free GitHub account if you have none, make a new repository, and upload everything in this folder (the "Add file > Upload files" button works).
2. Create a free Render account at render.com and choose New > Blueprint. Pick your repository. `render.yaml` already holds the settings.
3. Click Apply. After a few minutes Render shows your game's address, such as `https://hidden-hand.onrender.com`.

Notes for the free plan: the server goes to sleep when nobody has used it for a while, and the first visit afterwards can take up to a minute. Open the link yourself a minute before your friends arrive. Rooms live in the server's memory, so a sleep or restart ends any game in progress. Any host that keeps a Node program running works too (Railway, Fly.io, a small VPS). Serverless platforms are a poor fit because the game holds connections open.

## Rules

- Two clue rounds, one word each. You cannot say your card's name, and a word can be used once per hand.
- Everyone votes for who holds no card. A tie means nobody is caught.
- A caught imposter gets one typed guess at the card. Small typos are forgiven.
- Everyone is imposter about equally often across the ten hands.

Points: spot the imposter +3. Crew win +1 each. Imposter escapes +4. Imposter steals the card +3. Imposter fools a voter +1 each. Most points wins; ties go to the most correct votes.

Timers keep a stalled player from freezing the table: 45 seconds per clue, 60 to vote, 40 to guess, 25 between hands. They can be changed with the `CLUE_MS`, `VOTE_MS`, `GUESS_MS` and `RESULT_MS` environment variables.
