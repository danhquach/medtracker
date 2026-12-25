package app.medtracker.android;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The installed app's version (MT-205), the same one Android's app info shows, for Settings > About. */
@CapacitorPlugin(name = "AppVersion")
public class AppVersionPlugin extends Plugin {

    @PluginMethod
    public void get(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("name", info.versionName);
            ret.put("code", PackageInfoCompat.getLongVersionCode(info));
            call.resolve(ret);
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("Version not available", e);
        }
    }
}
