import { degrees } from "./geometry.js";

export function skyDirection(azimuth, elevation) {
  const az = degrees(azimuth), el = degrees(elevation);
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el), Math.sin(el)];
}

export function moonDirection(latitude, longitude, time) {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return [0, 0, -1];

  // Low-order lunar ephemeris: ecliptic coordinates, then the local horizon.
  const days = time / 86400000 - 10957.5;
  const meanLongitude = 218.316 + 13.176396 * days;
  const anomaly = degrees(134.963 + 13.064993 * days);
  const lon = degrees(meanLongitude + 6.289 * Math.sin(anomaly));
  const lat = degrees(5.128) * Math.sin(degrees(93.272 + 13.229350 * days));
  const tilt = degrees(23.4393);
  const x = Math.cos(lat) * Math.cos(lon);
  const y = Math.cos(lat) * Math.sin(lon) * Math.cos(tilt) - Math.sin(lat) * Math.sin(tilt);
  const z = Math.cos(lat) * Math.sin(lon) * Math.sin(tilt) + Math.sin(lat) * Math.cos(tilt);
  const hour = degrees(280.460618 + 360.9856474 * days + longitude) - Math.atan2(y, x);
  const observer = degrees(latitude);
  const decCos = Math.hypot(x, y);
  const east = -decCos * Math.sin(hour);
  const north = z * Math.cos(observer) - decCos * Math.cos(hour) * Math.sin(observer);
  const distance = 385001 - 20905 * Math.cos(anomaly);
  const up = z * Math.sin(observer) + decCos * Math.cos(hour) * Math.cos(observer) - 6371 / distance;
  const length = Math.hypot(east, north, up);
  return [east / length, north / length, up / length];
}

export const SKY_VERTEX = `
  attribute vec2 position;
  varying mediump vec2 screen;
  void main() {
    screen = position;
    gl_Position = vec4(position, 0.0, 1.0);
  }
`;

export const SKY_FRAGMENT = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  varying mediump vec2 screen;
  uniform vec3 horizontal, vertical, camera, eye, sun, moon, meteor;
  uniform vec2 projection, cloudDrift;
  uniform vec4 weather, weatherTime;
  uniform float solarElevation, weatherWind;
  const float TAU = 6.28318530718;

  float hash(vec2 p) {
    vec3 n = fract(vec3(p.xyx) * 0.1031);
    n += dot(n, n.yzx + 33.33);
    return fract((n.x + n.y) * n.z);
  }

  float noise(vec2 p, float period) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 next = i + vec2(1, 0);
    if (period > 0.0) {
      i.x = mod(i.x, period);
      next.x = mod(next.x, period);
    }
    return mix(mix(hash(i), hash(next), f.x),
               mix(hash(i + vec2(0, 1)), hash(next + vec2(0, 1)), f.x), f.y);
  }

  float noise(vec2 p) { return noise(p, 0.0); }

  float starlight(float azimuth, float altitude) {
    vec2 cell = vec2((azimuth / TAU + 0.5) * 336.0, altitude * 52.0);
    vec2 key = vec2(mod(floor(cell.x), 336.0), floor(cell.y));
    float seed = hash(key);
    if (seed < 0.932) return 0.0;
    vec2 center = 0.22 + 0.56 * vec2(hash(key + 11.0), hash(key + 32.0));
    float size = mix(0.030, 0.102, hash(key + 22.0));
    float cycles = floor((2.1 + 3.5 * seed) * (32.0 / TAU) + 0.5);
    float sparkle = 0.68 + 0.32 * sin(weatherTime.x * cycles + seed * 241.0);
    return (1.0 - smoothstep(size * 0.22, size, length(fract(cell) - center))) * sparkle;
  }

  float hill(float a, float shift) {
    return 0.55 + 0.23 * sin(3.0 * a + shift) + 0.12 * sin(7.0 * a - shift)
      + 0.065 * sin(13.0 * a + shift) + 0.035 * sin(29.0 * a);
  }

  float rain(vec2 point) {
    point.x += point.y * (0.25 - weatherWind * 0.28);
    vec2 column = vec2(point.x * 47.0, point.y * 11.0 + weatherTime.y);
    vec2 cell = vec2(floor(column.x), mod(floor(column.y), 128.0));
    float seed = hash(cell);
    if (seed > 0.22 * weather.z) return 0.0;
    float width = abs(fract(column.x) - (0.27 + 0.46 * hash(cell + 19.0)));
    float streak = 1.0 - smoothstep(0.018, 0.068, width);
    float fade = smoothstep(0.08, 0.25, fract(column.y)) * (1.0 - smoothstep(0.51, 0.91, fract(column.y)));
    return streak * fade;
  }

  float snow(vec2 point) {
    point.x += sin(weatherTime.w + point.y * 5.0) * 0.035 - point.y * weatherWind * 0.35;
    vec2 patch = point * vec2(17.0, 20.0) + vec2(0, weatherTime.z);
    vec2 cell = vec2(floor(patch.x), mod(floor(patch.y), 128.0));
    if (hash(cell) > 0.19 * weather.w) return 0.0;
    vec2 center = 0.25 + vec2(hash(cell + 7.0), hash(cell + 12.0)) * 0.5;
    return 1.0 - smoothstep(0.032, 0.096, length(fract(patch) - center));
  }

  vec3 meadow(vec3 ray, float light, float warm) {
    float distance = eye.z / max(0.0005, -ray.z);
    vec2 ground = eye.xy + ray.xy * distance;
    float patches = noise(ground * 0.31) * 0.66 + noise(ground * 1.21) * 0.34;
    float small = 0.0;
    if (distance < 44.0) {
      float detail = 1.0 - smoothstep(13.0, 44.0, distance);
      small = (noise(ground * vec2(27.0, 58.0)) - 0.50) * 0.20 * detail;
    }
    vec3 grass = mix(vec3(0.25, 0.36, 0.16), vec3(0.43, 0.55, 0.25), patches + small);
    grass *= mix(vec3(0.20, 0.29, 0.48), vec3(1.0), light);
    grass *= mix(vec3(0.85, 0.76, 0.61), vec3(1.0), warm);
    return grass;
  }

  vec4 weatherEffects(vec3 color, float daylight, float altitude) {
    if (weather.y > 0.0) {
      vec3 mist = mix(vec3(0.13, 0.17, 0.24), vec3(0.69, 0.73, 0.73), daylight);
      float fog = weather.y * (0.22 + 0.75 * exp(-abs(altitude - 0.007) * 8.0));
      color = mix(color, mist, fog);
    }
    vec2 effect = vec2(screen.x * projection.y / projection.x, screen.y);
    if (weather.z > 0.0) color = mix(color, vec3(0.74, 0.84, 0.92), rain(effect) * 0.42);
    if (weather.w > 0.0) color = mix(color, vec3(0.93, 0.96, 1.0), snow(effect) * 0.73);
    return vec4(color, 1.0);
  }

  void main() {
    vec3 ray = normalize(-camera + horizontal * (screen.x / projection.x)
      + vertical * (screen.y / projection.y));
    float daylight = smoothstep(-8.0, 16.0, solarElevation);
    float blueHour = smoothstep(-17.0, -4.0, solarElevation);
    float overcast = smoothstep(0.56, 1.0, weather.x);
    float lawnLight = (0.25 * blueHour + 0.75 * daylight) * (1.0 - 0.26 * overcast);
    // At this angle the grass already covers every sky and terrain layer.
    if (ray.z <= -0.067) {
      float groundAltitude = weather.y > 0.0 ? asin(clamp(ray.z, -1.0, 1.0)) : 0.0;
      gl_FragColor = weatherEffects(meadow(ray, lawnLight, daylight), daylight, groundAltitude);
      return;
    }
    float altitude = asin(clamp(ray.z, -1.0, 1.0));
    float azimuth = atan(ray.x, ray.y);
    float twilight = blueHour * (1.0 - smoothstep(1.0, 16.0, solarElevation));
    float horizon = exp(-max(altitude, 0.0) * 4.7);
    float towardSun = max(0.0, dot(ray, sun));

    vec3 night = mix(vec3(0.019, 0.029, 0.083), vec3(0.11, 0.16, 0.26), horizon);
    vec3 day = mix(vec3(0.20, 0.49, 0.77), vec3(0.77, 0.86, 0.90), horizon);
    vec3 color = mix(night, day, daylight);
    float blush = twilight * exp(-abs(altitude - 0.014) * 9.0) * (0.32 + 0.68 * pow(towardSun, 5.0));
    color = mix(color, vec3(0.98, 0.45, 0.26), blush * 0.87);
    color += vec3(0.16, 0.09, 0.09) * twilight * (1.0 - horizon);

    vec2 clouds = ray.xy / (0.25 + max(0.0, ray.z)) - cloudDrift;
    float wisps = noise(clouds * vec2(4.0, 7.0), 128.0) * 0.7
                + noise(clouds * vec2(10.0, 16.0), 320.0) * 0.3;
    float threshold = 0.65 - weather.x * 0.31;
    float cloud = smoothstep(threshold, threshold + 0.2, wisps) * smoothstep(0.006, 0.096, altitude);
    color = mix(color, mix(vec3(0.96, 0.66, 0.49), vec3(0.96, 0.97, 0.98), daylight),
      cloud * (0.24 * daylight + twilight * 0.39));
    vec3 heavyCloud = mix(vec3(0.055, 0.070, 0.104), vec3(0.48, 0.53, 0.56), daylight);
    color = mix(color, heavyCloud + (wisps - 0.55) * 0.16, overcast * (0.63 + 0.33 * cloud));
    float transmission = (1.0 - overcast) * (1.0 - cloud * smoothstep(0.12, 0.53, weather.x));
    transmission *= 1.0 - 0.74 * weather.y;

    if (altitude > 0.0 && solarElevation < -5.0) {
      color += vec3(0.74, 0.80, 1.0) * starlight(azimuth, altitude) * transmission
        * (1.0 - smoothstep(-16.0, -5.0, solarElevation)) * smoothstep(0.032, 0.14, altitude);
      if (meteor.z >= 0.0) {
        float progress = meteor.z;
        vec2 head = vec2(meteor.x + 0.16 * progress, meteor.y - 0.068 * progress);
        float horizontalDistance = mod(azimuth - head.x + 3.14159265, TAU) - 3.14159265;
        vec2 offset = vec2(horizontalDistance, altitude - head.y);
        vec2 tail = vec2(-0.10, 0.043);
        float along = clamp(dot(offset, tail) / dot(tail, tail), 0.0, 1.0);
        float trail = 1.0 - smoothstep(0.00055, 0.0025, length(offset - along * tail));
        color += vec3(0.67, 0.81, 1.0) * trail * transmission * (1.0 - along) * sin(progress * 3.14159265);
      }
    }

    if (solarElevation > -0.65 && towardSun > 0.96) {
      float separation = length(cross(ray, sun));
      color += vec3(0.35, 0.20, 0.075) * exp(-separation * 27.0) * transmission;
      color = mix(color, vec3(1.0, 0.94, 0.71), (1.0 - smoothstep(0.0092, 0.0114, separation)) * transmission);
    }
    float towardMoon = dot(ray, moon);
    if (moon.z > 0.0 && towardMoon > 0.9997) {
      float lunarSeparation = length(cross(ray, moon));
      if (lunarSeparation < 0.0105) {
        vec3 disc = (ray - moon * towardMoon) / 0.010;
        vec3 normal = disc - moon * sqrt(max(0.0, 1.0 - dot(disc, disc)));
        float lit = smoothstep(-0.06, 0.06, dot(normal, sun));
        float surface = 0.86 + 0.14 * noise(disc.xy * 5.4 + vec2(3.0, 9.0));
        vec3 lunarColor = mix(color * 0.87, vec3(0.92, 0.95, 1.0) * surface, lit);
        color = mix(color, lunarColor, (1.0 - smoothstep(0.0096, 0.0105, lunarSeparation))
          * (1.0 - 0.68 * daylight) * transmission);
      }
    }

    if (altitude < 0.100) {
      float distant = 0.008 + 0.090 * hill(azimuth, 1.1);
      float middle = 0.005 + 0.062 * hill(azimuth, 3.8);
      float near = 0.002 + 0.034 * hill(azimuth, 5.9);
      near += 0.009 * smoothstep(0.4, 0.83, noise(vec2(330.0 * cos(azimuth), 330.0 * sin(azimuth))));
      vec3 haze = mix(vec3(0.066, 0.102, 0.167), vec3(0.47, 0.61, 0.64), daylight);
      haze = mix(haze, vec3(0.48, 0.38, 0.36), twilight * 0.35);
      color = mix(color, haze, 1.0 - smoothstep(distant - 0.0015, distant + 0.0015, altitude));
      color = mix(color, haze * vec3(0.78, 0.88, 0.84), 1.0 - smoothstep(middle - 0.001, middle + 0.001, altitude));
      color = mix(color, mix(vec3(0.043, 0.08, 0.111), vec3(0.23, 0.38, 0.26), daylight),
        1.0 - smoothstep(near - 0.001, near + 0.001, altitude));
    }

    if (ray.z < 0.0) {
      vec3 grass = meadow(ray, lawnLight, daylight);
      color = mix(color, grass, smoothstep(0.0, 0.067, -ray.z));
    }
    gl_FragColor = weatherEffects(color, daylight, altitude);
  }
`;
