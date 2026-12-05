package fr.proto.ecran;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.*;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.*;
import android.os.*;
import android.util.DisplayMetrics;
import android.view.Display;
import java.io.*;
import java.net.*;

/** Capture l'ecran et le envoie au relais ; relaie les gestes du navigateur. */
public class MirrorService extends Service {
    private volatile byte[] frame;
    private volatile boolean running;
    private String key, relay;
    private int width, height;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private HandlerThread thread;

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (running || intent == null) return START_NOT_STICKY;
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel("m", "Partage", NotificationManager.IMPORTANCE_LOW));
        Notification note = new Notification.Builder(this, "m")
                .setContentTitle("Ecran partage").setSmallIcon(android.R.drawable.ic_menu_view).build();
        if (Build.VERSION.SDK_INT >= 29)
            startForeground(1, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        else startForeground(1, note);

        key = intent.getStringExtra("key");
        relay = intent.getStringExtra("relay");
        DisplayMetrics m = new DisplayMetrics();
        getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
        width = m.widthPixels;
        height = m.heightPixels;
        int w = width / 2, h = height / 2;

        projection = getSystemService(MediaProjectionManager.class)
                .getMediaProjection(intent.getIntExtra("code", 0), intent.getParcelableExtra("data"));
        thread = new HandlerThread("capture");
        thread.start();
        Handler handler = new Handler(thread.getLooper());
        projection.registerCallback(new MediaProjection.Callback() {
            @Override public void onStop() { stopSelf(); }
        }, handler);
        reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        reader.setOnImageAvailableListener(r -> {
            try (Image img = r.acquireLatestImage()) {
                if (img == null) return;
                Image.Plane p = img.getPlanes()[0];
                Bitmap full = Bitmap.createBitmap(p.getRowStride() / p.getPixelStride(), h, Bitmap.Config.ARGB_8888);
                full.copyPixelsFromBuffer(p.getBuffer());
                Bitmap cut = Bitmap.createBitmap(full, 0, 0, w, h);
                ByteArrayOutputStream jpg = new ByteArrayOutputStream();
                cut.compress(Bitmap.CompressFormat.JPEG, 60, jpg);
                frame = jpg.toByteArray();
            }
        }, handler);
        display = projection.createVirtualDisplay("miroir", w, h, m.densityDpi / 2,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, handler);
        running = true;
        new Thread(this::upload).start();
        return START_NOT_STICKY;
    }

    /** Envoie chaque image au relais et execute les gestes recus en reponse. */
    private void upload() {
        while (running) {
            try {
                byte[] f = frame;
                if (f != null) {
                    HttpURLConnection c = (HttpURLConnection) new URL(relay + "/up").openConnection();
                    c.setConnectTimeout(10000);
                    c.setReadTimeout(10000);
                    c.setDoOutput(true);
                    c.setRequestMethod("POST");
                    c.setRequestProperty("X-Key", key);
                    c.setRequestProperty("Content-Type", "image/jpeg");
                    c.setFixedLengthStreamingMode(f.length);
                    try (OutputStream out = c.getOutputStream()) { out.write(f); }
                    try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream()))) {
                        String line;
                        while ((line = in.readLine()) != null) touch(line);
                    }
                }
                Thread.sleep(150);
            } catch (Exception e) {
                SystemClock.sleep(1000);
            }
        }
    }

    private void touch(String line) {
        String[] v = line.split(",");
        TouchService t = TouchService.instance;
        if (t != null && v.length == 5)
            t.gesture(pos(v[0], width), pos(v[1], height), pos(v[2], width), pos(v[3], height),
                    Math.max(50, Math.min(2000, Long.parseLong(v[4]))));
    }

    private static float pos(String s, int size) {
        return Math.max(0f, Math.min(1f, Float.parseFloat(s))) * (size - 1);
    }

    @Override public void onDestroy() {
        running = false;
        if (display != null) display.release();
        if (projection != null) projection.stop();
        if (reader != null) reader.close();
        if (thread != null) thread.quitSafely();
        super.onDestroy();
    }
}
