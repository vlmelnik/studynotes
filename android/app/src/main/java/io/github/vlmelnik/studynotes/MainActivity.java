package io.github.vlmelnik.studynotes;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SnFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
