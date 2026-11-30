-- Where each driver starts and ends the day, for "Suggest schedule".
ALTER TABLE users ADD COLUMN home_address TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN home_lat REAL;
ALTER TABLE users ADD COLUMN home_lng REAL;
UPDATE users SET home_address = 'Weaver, AL', home_lat = 33.7515, home_lng = -85.8116 WHERE username = 'chare';
UPDATE users SET home_address = 'Cedar Bluff, AL', home_lat = 34.2201, home_lng = -85.6072 WHERE username = 'jwilliamson';
