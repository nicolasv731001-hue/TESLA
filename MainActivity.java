package fr.proto.ecran;

import android.app.Activity;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.*;

public class MainActivity extends Activity {
    private TextView text;
    private EditText relay, secret;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(40, 120, 40, 40);
        relay = field(box, "Adresse Render (https://...)", "relay");
        secret = field(box, "Cle secrete", "secret");
        button(box, "1. Activer le tactile", () -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)));
        button(box, "2. Partager mon ecran", () -> startActivityForResult(
                getSystemService(MediaProjectionManager.class).createScreenCaptureIntent(), 1));
        button(box, "Arreter", () -> { stopService(new Intent(this, MirrorService.class)); text.setText("Arrete"); });
        text = new TextView(this);
        text.setTextSize(18);
        text.setTextIsSelectable(true);
        box.addView(text);
        setContentView(box);
    }

    private void button(LinearLayout box, String label, Runnable action) {
        Button b = new Button(this);
        b.setText(label);
        b.setOnClickListener(v -> action.run());
        box.addView(b);
    }

    private EditText field(LinearLayout box, String hint, String name) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setSingleLine();
        e.setText(getPreferences(MODE_PRIVATE).getString(name, ""));
        box.addView(e);
        return e;
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request != 1 || result != RESULT_OK) return;
        String url = relay.getText().toString().trim().replaceAll("/+$", "");
        String key = secret.getText().toString().trim();
        if (!url.startsWith("https://") || !key.matches("[A-Za-z0-9_-]{20,}")) {
            text.setText("Adresse https et cle d'au moins 20 lettres ou chiffres obligatoires");
            return;
        }
        getPreferences(MODE_PRIVATE).edit().putString("relay", url).putString("secret", key).apply();
        startForegroundService(new Intent(this, MirrorService.class)
                .putExtra("code", result).putExtra("data", data).putExtra("key", key).putExtra("relay", url));
        text.setText("\nDans la voiture, ouvre :\n" + url + "/v/" + key);
    }
}
