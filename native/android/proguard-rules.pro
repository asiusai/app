# Capacitor reads its plugin annotations by reflection. R8 full mode treats an annotation type
# that is not kept as never instantiated, so it folds every annotation lookup to null. Capacitor
# then reports no permissions for any plugin: permission checks return nothing and permission
# requests do nothing, without an error.
-keepattributes RuntimeVisibleAnnotations,RuntimeVisibleParameterAnnotations,AnnotationDefault
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keep @interface com.getcapacitor.NativePlugin { *; }

# WebRTC native code finds its Java classes and methods by name (@CalledByNative) and JNI Zero bridge.
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**
-keep class org.jni_zero.** { *; }
-dontwarn org.jni_zero.**
