package app.medtracker.android;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Update button (MT-217): opens Obtainium, which checks this app for an update. A plain link would open
 * it inside this app's task, where Android's install prompt never shows and the update hangs.
 */
@CapacitorPlugin(name = "Obtainium")
public class ObtainiumPlugin extends Plugin {

    @PluginMethod
    public void checkForUpdate(PluginCall call) {
        Uri link = Uri.parse("obtainium://refresh?id=" + getContext().getPackageName());
        Intent intent = new Intent(Intent.ACTION_VIEW, link);
        intent.setPackage("dev.imranr.obtainium");
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("Obtainium isn't installed");
        }
    }
}
