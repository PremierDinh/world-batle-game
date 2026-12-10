# Steel Front — Multiplayer

## Run locally

1. Install Node.js 18 or newer.
2. Open PowerShell in this folder.
3. Run `npm install` once.
4. Start the battle server with `npm start`.
5. Open `http://localhost:8080` in the browser.

On phones and tablets, start the game in landscape mode. It requests fullscreen and landscape orientation when the browser supports them; otherwise, rotate the device when prompted. Use the left joystick to drive and steer, drag the right side to aim, and tap **FIRE** or **SCOPE**. New touch-device profiles default to low graphics settings for better performance.

## Play with another person on the same Wi-Fi

1. Find the host computer's local IPv4 address with `ipconfig`.
2. Start the server on the host computer.
3. The other player opens `http://HOST_IP:8080`.
4. Both players should see **Connected to battle server** and the ally count should increase.

The current multiplayer layer synchronizes player position, heading, aim, health, and shots. Enemy waves remain local to each client for this first playable version; the next networking step is moving wave spawning, enemy AI, damage, and victory conditions to the server-authoritative simulation.
