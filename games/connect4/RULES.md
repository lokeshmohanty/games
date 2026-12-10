# Connect 4

Drop your discs into the frame and be the first to line up four of your colour in a row.

## How to play
- Two players: **red** (Team A) and **yellow** (Team B). Playing alone, a bot takes the other side.
- Each side's discs are drawn in its player's own colour, picked in the party (**Your colour**); red and yellow are the sides' colours until someone picks. Red's discs are solid and yellow's have a hollow centre, whatever their colours. The example below uses red and yellow.
- The board has 7 columns and 6 rows. You take turns, one disc each.
- Before the game the host may pick a bigger board, 8×7 or 9×7, and on those, **five** in a row to win instead of four. Everything below works the same, with your line's length in place of four.
- The host may also turn on a **turn timer** (15, 30 or 60 seconds). The seconds count down at the top while it is your turn. If they run out, you are told to play now, and the other player can vote to skip your turn.
- Who moves first is picked at random for the first game. After that it alternates: on **PLAY AGAIN**, whoever went second last time goes first.
- On your turn, pick a column. Your disc falls to the lowest empty space in it.
- A full column cannot be played; choose another.
- The bot does not always play the same game: where two or more columns look about as good to it, it picks one at random. It always takes a win and always blocks one.

## Scoring
- There are no points. A line of four of your discs ends the game at once.
- Four in a row counts across, up and down, or on either diagonal.

## Winning
- The first player to make four in a row wins.
- If all 42 spaces fill up with no line of four, the game is a draw.
- If your opponent leaves the party during the game, you win.
- The end card offers **PLAY AGAIN** for a rematch.

## Example
Columns are numbered 1 to 7 from the left.

1. Red drops in column 4. The disc lands on the bottom row.
2. Yellow drops in column 4 too. Their disc sits on top of red's.
3. Red plays 3, yellow plays 3 (on top of red), red plays 5. Red now has three in a row along the bottom: columns 3, 4 and 5.
4. Yellow must block one end, say column 2.
5. Red drops in column 6. The bottom row now reads red in 3, 4, 5 and 6: four in a row, and red wins.

## Controls
- Tap or click anywhere in a column to drop your disc there.
- On a computer, the column under the mouse is highlighted before you click.
