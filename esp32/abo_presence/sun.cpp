// 日出日落：NTP 对时 + 按经纬度算当天日出、日落（误差一两分钟）
#include "app.h"
#include <time.h>
#include <math.h>

static const double TZ_HOURS = 8.0;      // 北京时间
static int   cacheDay = -1;
static float cLat = 999, cLon = 999;
static int   riseM = -1, setM = -1;

static double norm(double v, double m) { v = fmod(v, m); return v < 0 ? v + m : v; }
static double rad(double d) { return d * M_PI / 180.0; }
static double deg(double r) { return r * 180.0 / M_PI; }

// 返回当地时间离午夜多少分钟，极昼极夜返回 -1
static int calc(int yday, double lat, double lon, bool rise) {
  double lngHour = lon / 15.0;
  double t = yday + ((rise ? 6.0 : 18.0) - lngHour) / 24.0;
  double M = 0.9856 * t - 3.289;
  double L = norm(M + 1.916 * sin(rad(M)) + 0.020 * sin(rad(2 * M)) + 282.634, 360);
  double RA = norm(deg(atan(0.91764 * tan(rad(L)))), 360);
  RA += floor(L / 90) * 90 - floor(RA / 90) * 90;
  RA /= 15.0;
  double sinDec = 0.39782 * sin(rad(L));
  double cosDec = cos(asin(sinDec));
  double cosH = (cos(rad(90.833)) - sinDec * sin(rad(lat))) / (cosDec * cos(rad(lat)));
  if (cosH > 1 || cosH < -1) return -1;
  double H = rise ? 360 - deg(acos(cosH)) : deg(acos(cosH));
  H /= 15.0;
  double T = H + RA - 0.06571 * t - 6.622;
  double local = norm(T - lngHour + TZ_HOURS, 24);
  return (int)lround(local * 60) % 1440;
}

void sunBegin() {
  configTzTime("CST-8", "ntp.aliyun.com", "ntp.tencent.com", "cn.pool.ntp.org");
}

bool sunReady() { return time(nullptr) > 1700000000; }

static void refresh() {
  time_t t = time(nullptr);
  struct tm lt; localtime_r(&t, &lt);
  if (lt.tm_yday == cacheDay && cfg.s.lat == cLat && cfg.s.lon == cLon) return;
  cacheDay = lt.tm_yday; cLat = cfg.s.lat; cLon = cfg.s.lon;
  riseM = calc(lt.tm_yday + 1, cLat, cLon, true);
  setM  = calc(lt.tm_yday + 1, cLat, cLon, false);
  Serial.printf("[日出日落] 日出 %02d:%02d  日落 %02d:%02d\n", riseM / 60, riseM % 60, setM / 60, setM % 60);
}

int sunRiseMin() { if (!sunReady()) return -1; refresh(); return riseM; }
int sunSetMin()  { if (!sunReady()) return -1; refresh(); return setM; }

int nowMin() {
  time_t t = time(nullptr);
  struct tm lt; localtime_r(&t, &lt);
  return lt.tm_hour * 60 + lt.tm_min;
}

// 白天：从「日出 + a 分钟」到「日落 + b 分钟」
bool sunDay(int a, int b) {
  int r = sunRiseMin(), s = sunSetMin();
  if (r < 0 || s < 0) return false;
  int n = nowMin();
  return n >= r + a && n < s + b;
}
