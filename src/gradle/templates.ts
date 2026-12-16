import { ProjectTemplate } from './types';
import kmpSettingsGradle from '../../kotlin-multiplatform/settings.gradle.kts?raw';
import kmpGradleProps from '../../kotlin-multiplatform/gradle.properties?raw';
import kmpLibsVersions from '../../kotlin-multiplatform/gradle/libs.versions.toml?raw';
import kmpRootBuildGradle from '../../kotlin-multiplatform/build.gradle.kts?raw';
import kmpComposeBuildGradle from '../../kotlin-multiplatform/composeApp/build.gradle.kts?raw';
import kmpAndroidManifest from '../../kotlin-multiplatform/composeApp/src/androidMain/AndroidManifest.xml?raw';
import kmpStringsXml from '../../kotlin-multiplatform/composeApp/src/androidMain/res/values/strings.xml?raw';
import kmpModelsKt from '../../kotlin-multiplatform/composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/model/GradleModels.kt?raw';
import kmpTemplatesKt from '../../kotlin-multiplatform/composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/templates/DefaultTemplates.kt?raw';
import kmpEngineKt from '../../kotlin-multiplatform/composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/engine/GradleEngine.kt?raw';
import kmpAppUiKt from '../../kotlin-multiplatform/composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/ui/GradleStudioApp.kt?raw';
import kmpMainActivityKt from '../../kotlin-multiplatform/composeApp/src/androidMain/kotlin/com/gradlestudio/kmp/MainActivity.kt?raw';
import kmpDesktopMainKt from '../../kotlin-multiplatform/composeApp/src/desktopMain/kotlin/com/gradlestudio/kmp/DesktopMain.kt?raw';
import kmpTestKt from '../../kotlin-multiplatform/composeApp/src/commonTest/kotlin/com/gradlestudio/kmp/GradleEngineTest.kt?raw';
import kmpCiWorkflow from '../../kotlin-multiplatform/.github/workflows/build-kotlin-multiplatform.yml?raw';

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  {
    id: 'java-application',
    name: 'Aplicación Java CLI',
    subtitle: 'Groovy DSL · Java 21 · JUnit 5',
    dsl: 'groovy',
    files: [
      {
        path: 'settings.gradle',
        language: 'gradle',
        content: `rootProject.name = 'calculadora-gradle'
`,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: `org.gradle.jvmargs=-Xmx1024m -Dfile.encoding=UTF-8
org.gradle.caching=true
org.gradle.parallel=true
`,
      },
      {
        path: 'build.gradle',
        language: 'gradle',
        content: `plugins {
    id 'java'
    id 'application'
}

group = 'com.ejemplo.app'
version = '1.0.0'

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    testImplementation 'org.junit.jupiter:junit-jupiter:5.11.0'
}

application {
    mainClass = 'com.ejemplo.app.Main'
}

tasks.named('test') {
    useJUnitPlatform()
}

tasks.register('saludo') {
    group = 'Custom'
    description = 'Muestra información del artefacto compilado'
    dependsOn 'classes'
    doLast {
        println 'Proyecto listo: com.ejemplo.app v1.0.0'
    }
}
`,
      },
      {
        path: 'src/main/resources/application.properties',
        language: 'properties',
        content: `app.nombre=Calculadora Gradle
app.entorno=produccion
app.precision=2
`,
      },
      {
        path: 'src/main/java/com/ejemplo/app/Calculadora.java',
        language: 'java',
        content: `package com.ejemplo.app;

public class Calculadora {
    public int sumar(int a, int b) {
        return a + b;
    }

    public int restar(int a, int b) {
        return a - b;
    }

    public int multiplicar(int a, int b) {
        return a * b;
    }

    public int factorial(int n) {
        if (n <= 1) {
            return 1;
        }
        int resultado = 1;
        for (int i = 2; i <= n; i++) {
            resultado = resultado * i;
        }
        return resultado;
    }
}
`,
      },
      {
        path: 'src/main/java/com/ejemplo/app/Main.java',
        language: 'java',
        content: `package com.ejemplo.app;

public class Main {
    public static void main(String[] args) {
        Calculadora calc = new Calculadora();
        int suma = calc.sumar(14, 28);
        int prod = calc.multiplicar(6, 7);
        int fact = calc.factorial(5);

        System.out.println("Iniciando Calculadora Gradle...");
        System.out.println("14 + 28 = " + suma);
        System.out.println("6 * 7 = " + prod);
        System.out.println("5! = " + fact);
    }
}
`,
      },
      {
        path: 'src/test/java/com/ejemplo/app/CalculadoraTest.java',
        language: 'java',
        content: `package com.ejemplo.app;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class CalculadoraTest {
    @Test
    void debeSumarCorrectamente() {
        Calculadora calc = new Calculadora();
        int total = calc.sumar(10, 15);
        assertEquals(25, total);
    }

    @Test
    void debeCalcularFactorial() {
        Calculadora calc = new Calculadora();
        int valor = calc.factorial(5);
        assertEquals(120, valor);
    }

    @Test
    void debeRestarNumeros() {
        Calculadora calc = new Calculadora();
        assertTrue(calc.restar(20, 8) == 12);
    }
}
`,
      },
    ],
  },
  {
    id: 'multi-module-kts',
    name: 'Multi-Módulo Kotlin DSL',
    subtitle: 'Kotlin DSL (.kts) · :core + :app · Java 17',
    dsl: 'kotlin',
    files: [
      {
        path: 'settings.gradle.kts',
        language: 'kotlin',
        content: `rootProject.name = "plataforma-modular"

include(":core", ":app")
`,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: `org.gradle.jvmargs=-Xmx2048m
org.gradle.caching=true
org.gradle.parallel=true
kotlin.code.style=official
`,
      },
      {
        path: 'build.gradle.kts',
        language: 'kotlin',
        content: `group = "io.modular"
version = "2.1.0"

repositories {
    mavenCentral()
}
`,
      },
      {
        path: 'core/build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("java-library")
}

group = "io.modular.core"
version = "2.1.0"

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
}

repositories {
    mavenCentral()
}

dependencies {
    api("org.slf4j:slf4j-api:2.0.16")
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")
}
`,
      },
      {
        path: 'core/src/main/java/io/modular/core/MotorMetricas.java',
        language: 'java',
        content: `package io.modular.core;

public class MotorMetricas {
    public int calcularPorcentaje(int completadas, int total) {
        if (total <= 0) {
            return 0;
        }
        return (completadas * 100) / total;
    }

    public String formatearEstado(String modulo, int porcentaje) {
        return modulo + " -> " + porcentaje + "% completado";
    }
}
`,
      },
      {
        path: 'core/src/test/java/io/modular/core/MotorMetricasTest.java',
        language: 'java',
        content: `package io.modular.core;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class MotorMetricasTest {
    @Test
    void calculaPorcentajeValido() {
        MotorMetricas motor = new MotorMetricas();
        assertEquals(75, motor.calcularPorcentaje(3, 4));
    }
}
`,
      },
      {
        path: 'app/build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("application")
}

group = "io.modular.app"
version = "2.1.0"

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(17))
    }
}

repositories {
    mavenCentral()
}

dependencies {
    implementation(project(":core"))
    implementation("com.google.guava:guava:33.3.1-jre")
    testImplementation("org.junit.jupiter:junit-jupiter:5.11.0")
}

application {
    mainClass.set("io.modular.app.AppLauncher")
}
`,
      },
      {
        path: 'app/src/main/java/io/modular/app/AppLauncher.java',
        language: 'java',
        content: `package io.modular.app;

import io.modular.core.MotorMetricas;

public class AppLauncher {
    public static void main(String[] args) {
        MotorMetricas motor = new MotorMetricas();
        int avance = motor.calcularPorcentaje(9, 12);
        String resumen = motor.formatearEstado(":app", avance);
        System.out.println("Ejecutando módulo :app con dependencia :core");
        System.out.println(resumen);
    }
}
`,
      },
    ],
  },
  {
    id: 'spring-boot-api',
    name: 'Servicio Spring Boot',
    subtitle: 'Groovy DSL · Spring Boot 3.4 · Java 21',
    dsl: 'groovy',
    files: [
      {
        path: 'settings.gradle',
        language: 'gradle',
        content: `rootProject.name = 'inventario-api'
`,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: `org.gradle.caching=true
org.gradle.parallel=true
`,
      },
      {
        path: 'build.gradle',
        language: 'gradle',
        content: `plugins {
    id 'java'
    id 'application'
    id 'org.springframework.boot' version '3.4.0'
}

group = 'com.empresa.inventario'
version = '0.9.4'

java {
    toolchain {
        languageVersion = JavaLanguageVersion.of(21)
    }
}

repositories {
    mavenCentral()
}

dependencies {
    implementation 'org.springframework.boot:spring-boot-starter-web:3.4.0'
    implementation 'com.fasterxml.jackson.core:jackson-databind:2.18.2'
    testImplementation 'org.springframework.boot:spring-boot-starter-test:3.4.0'
}

application {
    mainClass = 'com.empresa.inventario.InventarioApplication'
}
`,
      },
      {
        path: 'src/main/resources/application.properties',
        language: 'properties',
        content: `server.port=8080
spring.application.name=inventario-api
`,
      },
      {
        path: 'src/main/java/com/empresa/inventario/InventarioService.java',
        language: 'java',
        content: `package com.empresa.inventario;

public class InventarioService {
    public int calcularStockDisponible(int inicial, int vendidos, int repuestos) {
        return inicial - vendidos + repuestos;
    }

    public boolean requiereReposicion(int stockActual, int minimo) {
        return stockActual < minimo;
    }
}
`,
      },
      {
        path: 'src/main/java/com/empresa/inventario/InventarioApplication.java',
        language: 'java',
        content: `package com.empresa.inventario;

public class InventarioApplication {
    public static void main(String[] args) {
        InventarioService service = new InventarioService();
        int stock = service.calcularStockDisponible(120, 95, 10);
        boolean alerta = service.requiereReposicion(stock, 40);

        System.out.println("Spring Boot Context: inventario-api v0.9.4");
        System.out.println("Stock disponible: " + stock);
        System.out.println("Alerta reposicion: " + alerta);
    }
}
`,
      },
      {
        path: 'src/test/java/com/empresa/inventario/InventarioServiceTest.java',
        language: 'java',
        content: `package com.empresa.inventario;

import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class InventarioServiceTest {
    @Test
    void verificaStockDisponible() {
        InventarioService service = new InventarioService();
        assertEquals(35, service.calcularStockDisponible(120, 95, 10));
    }

    @Test
    void detectaStockBajo() {
        InventarioService service = new InventarioService();
        assertTrue(service.requiereReposicion(15, 40));
    }
}
`,
      },
    ],
  },
  {
    id: 'android-app',
    name: 'Módulo Android Kotlin',
    subtitle: 'Kotlin DSL · AGP 8.7 · SDK 35',
    dsl: 'kotlin',
    files: [
      {
        path: 'settings.gradle.kts',
        language: 'kotlin',
        content: `rootProject.name = "lector-qr-android"

include(":app")
`,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
org.gradle.caching=true
`,
      },
      {
        path: 'build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
`,
      },
      {
        path: 'app/build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.movil.lectorqr"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.movil.lectorqr"
        minSdk = 24
        targetSdk = 35
        versionCode = 12
        versionName = "1.4.0"
    }
}

repositories {
    google()
    mavenCentral()
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    testImplementation("junit:junit:4.13.2")
}
`,
      },
      {
        path: 'app/src/main/AndroidManifest.xml',
        language: 'xml',
        content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:label="Lector QR"
        android:allowBackup="true">
        <activity
            android:name=".MainActivity"
            android:exported="true" />
    </application>
</manifest>
`,
      },
      {
        path: 'app/src/main/java/com/movil/lectorqr/ValidadorCodigo.kt',
        language: 'kotlin',
        content: `package com.movil.lectorqr

class ValidadorCodigo {
    fun esValido(codigo: String): Boolean {
        return codigo.length >= 6
    }

    fun normalizar(codigo: String): String {
        return "QR-" + codigo
    }
}
`,
      },
      {
        path: 'app/src/main/java/com/movil/lectorqr/MainActivity.kt',
        language: 'kotlin',
        content: `package com.movil.lectorqr

class MainActivity {
    fun onCreate() {
        val validador = ValidadorCodigo()
        val codigo = "A84920"
        val salida = validador.normalizar(codigo)
        println("MainActivity iniciada · APK com.movil.lectorqr")
        println("Codigo escaneado: " + salida)
    }
}
`,
      },
      {
        path: 'app/src/test/java/com/movil/lectorqr/ValidadorCodigoTest.kt',
        language: 'kotlin',
        content: `package com.movil.lectorqr

import org.junit.Test
import org.junit.Assert.*

class ValidadorCodigoTest {
    @Test
    fun validaLongitudMinima() {
        val v = ValidadorCodigo()
        assertTrue(v.esValido("123456"))
    }
}
`,
      },
    ],
  },
  {
    id: 'android-native-compiler',
    name: 'App Android Nativa (Compilador APK)',
    subtitle: 'Kotlin · aapt2 + d8 + apksigner + Remoto',
    dsl: 'kotlin',
    files: [
      {
        path: 'settings.gradle.kts',
        language: 'kotlin',
        content: `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "GradleStudioNative"
include(":app")
`,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
org.gradle.caching=true
`,
      },
      {
        path: 'build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
}
`,
      },
      {
        path: 'app/build.gradle.kts',
        language: 'kotlin',
        content: `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.gradlestudio.nativebuilder"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.gradlestudio.nativebuilder"
        minSdk = 26
        // targetSdk 28 permite ejecutar binarios ARM64 en filesDir si no van en jniLibs/*.so
        targetSdk = 28
        versionCode = 1
        versionName = "1.0.0"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}

repositories {
    google()
    mavenCentral()
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    testImplementation("junit:junit:4.13.2")
}
`,
      },
      {
        path: 'app/src/main/AndroidManifest.xml',
        language: 'xml',
        content: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" />
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />

    <application
        android:allowBackup="true"
        android:extractNativeLibs="true"
        android:label="@string/app_name">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="com.gradlestudio.nativebuilder.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
    </application>
</manifest>
`,
      },
      {
        path: 'app/src/main/res/values/strings.xml',
        language: 'xml',
        content: `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">Gradle Studio Nativo</string>
    <string name="btn_compile_native">Compilar APK en dispositivo</string>
    <string name="btn_compile_remote">Compilar en servidor remoto</string>
</resources>
`,
      },
      {
        path: 'app/src/main/res/xml/file_paths.xml',
        language: 'xml',
        content: `<?xml version="1.0" encoding="utf-8"?>
<paths>
    <files-path name="apk_builds" path="builds/" />
    <cache-path name="apk_cache" path="/" />
</paths>
`,
      },
      {
        path: 'app/src/main/res/layout/activity_main.xml',
        language: 'xml',
        content: `<?xml version="1.0" encoding="utf-8"?>
<LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"
    android:layout_width="match_parent"
    android:layout_height="match_parent"
    android:orientation="vertical"
    android:padding="16dp">

    <TextView
        android:id="@+id/tvTitle"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:text="Compilador Nativo Android (ARM64)"
        android:textSize="18sp"
        android:textStyle="bold" />

    <EditText
        android:id="@+id/etProjectDir"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:hint="Ruta del proyecto Gradle"
        android:text="/sdcard/GradleProjects/MiApp" />

    <Button
        android:id="@+id/btnCompileNative"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:text="@string/btn_compile_native" />

    <Button
        android:id="@+id/btnCompileRemote"
        android:layout_width="match_parent"
        android:layout_height="wrap_content"
        android:text="@string/btn_compile_remote" />

    <TextView
        android:id="@+id/tvConsole"
        android:layout_width="match_parent"
        android:layout_height="match_parent"
        android:text="Listo para compilar con aapt2 + javac/kotlinc + d8 + apksigner." />
</LinearLayout>
`,
      },
      {
        path: 'app/src/main/java/com/gradlestudio/nativebuilder/ToolchainManager.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

import java.io.File

/**
 * Localiza los binarios nativos ARM64 empaquetados en jniLibs/arm64-v8a
 * (libaapt2.so, libopenjdk.so, libzipalign.so) y los recursos SDK en filesDir.
 */
class ToolchainManager(
    private val nativeLibDir: String,
    private val filesRootDir: String
) {
    fun getAapt2Path(): String {
        return nativeLibDir + "/libaapt2.so"
    }

    fun getZipalignPath(): String {
        return nativeLibDir + "/libzipalign.so"
    }

    fun getJavaBinary(): String {
        return filesRootDir + "/toolchain/jdk17-arm64/bin/java"
    }

    fun getAndroidJar(): String {
        return filesRootDir + "/toolchain/platforms/android-35/android.jar"
    }

    fun getD8Jar(): String {
        return filesRootDir + "/toolchain/build-tools/d8.jar"
    }

    fun getApkSignerJar(): String {
        return filesRootDir + "/toolchain/build-tools/apksigner.jar"
    }

    fun isToolchainReady(): Boolean {
        val aapt2 = File(getAapt2Path())
        val androidJar = File(getAndroidJar())
        return aapt2.exists() && androidJar.exists()
    }
}
`,
      },
      {
        path: 'app/src/main/java/com/gradlestudio/nativebuilder/NativeApkCompiler.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

import java.io.File

/**
 * Pipeline real de compilacion Android en dispositivo ARM64:
 * 1) aapt2 compile + link (AXML binario + resources.arsc + R.java)
 * 2) javac / kotlinc -> archivos .class
 * 3) d8 -> classes.dex
 * 4) zipalign + apksigner -> app-debug.apk instalable
 */
class NativeApkCompiler(private val toolchain: ToolchainManager) {

    fun buildCommandPlan(projectDir: String, outApk: String): List<String> {
        val step1 = toolchain.getAapt2Path() + " compile --dir " + projectDir + "/app/src/main/res -o " + projectDir + "/build/res.zip"
        val step2 = toolchain.getAapt2Path() + " link -I " + toolchain.getAndroidJar() + " --manifest " + projectDir + "/app/src/main/AndroidManifest.xml -o " + projectDir + "/build/unsigned.apk"
        val step3 = toolchain.getJavaBinary() + " -jar " + toolchain.getD8Jar() + " --output " + projectDir + "/build/dex " + projectDir + "/build/classes"
        val step4 = toolchain.getZipalignPath() + " -f 4 " + projectDir + "/build/unsigned.apk " + projectDir + "/build/aligned.apk"
        val step5 = toolchain.getJavaBinary() + " -jar " + toolchain.getApkSignerJar() + " sign --out " + outApk + " " + projectDir + "/build/aligned.apk"
        return listOf(step1, step2, step3, step4, step5)
    }

    fun executeProcess(command: List<String>, workDir: File): Int {
        val pb = ProcessBuilder(command)
        pb.directory(workDir)
        pb.redirectErrorStream(true)
        val env = pb.environment()
        env["ANDROID_SDK_ROOT"] = workDir.absolutePath
        val process = pb.start()
        return process.waitFor()
    }
}
`,
      },
      {
        path: 'app/src/main/java/com/gradlestudio/nativebuilder/RemoteCompilerClient.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * Cliente secundario para delegar la compilacion al servidor remoto (/api/remote-compiler/build)
 * cuando el dispositivo no cuenta con binarios ARM64 locales.
 */
class RemoteCompilerClient(private val endpointUrl: String) {

    fun triggerRemoteBuild(payloadJson: String): Int {
        val url = URL(endpointUrl)
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = "POST"
        conn.setRequestProperty("Content-Type", "application/json")
        conn.doOutput = true
        val writer = OutputStreamWriter(conn.outputStream)
        writer.write(payloadJson)
        writer.flush()
        writer.close()
        return conn.responseCode
    }
}
`,
      },
      {
        path: 'app/src/main/java/com/gradlestudio/nativebuilder/ApkInstaller.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

import android.content.Context
import android.content.Intent
import androidx.core.content.FileProvider
import java.io.File

class ApkInstaller {
    fun installApk(context: Context, apkFile: File) {
        val uri = FileProvider.getUriForFile(
            context,
            "com.gradlestudio.nativebuilder.fileprovider",
            apkFile
        )
        val intent = Intent(Intent.ACTION_VIEW)
        intent.setDataAndType(uri, "application/vnd.android.package-archive")
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
    }
}
`,
      },
      {
        path: 'app/src/main/java/com/gradlestudio/nativebuilder/MainActivity.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

class MainActivity {
    fun onCreate() {
        val manager = ToolchainManager(
            "/data/app/com.gradlestudio.nativebuilder/lib/arm64",
            "/data/user/0/com.gradlestudio.nativebuilder/files"
        )
        val compiler = NativeApkCompiler(manager)
        val plan = compiler.buildCommandPlan("/sdcard/MiProyecto", "/sdcard/MiProyecto/app-debug.apk")
        println("Gradle Studio Nativo iniciado (com.gradlestudio.nativebuilder)")
        println("Pasos nativos configurados: " + plan.size)
        println("Compilador remoto secundario listo: /api/remote-compiler/build")
    }
}
`,
      },
      {
        path: 'app/src/test/java/com/gradlestudio/nativebuilder/ToolchainConfigTest.kt',
        language: 'kotlin',
        content: `package com.gradlestudio.nativebuilder

import org.junit.Assert.assertEquals
import org.junit.Test

class ToolchainConfigTest {
    @Test
    fun verifyNativePaths() {
        val manager = ToolchainManager("/app/lib/arm64", "/app/files")
        assertEquals("/app/lib/arm64/libaapt2.so", manager.getAapt2Path())
        assertEquals("/app/files/toolchain/build-tools/d8.jar", manager.getD8Jar())
    }
}
`,
      },
    ],
  },
  {
    id: 'gradle-studio-kmp',
    name: 'Gradle Studio Kotlin (Móvil + PC)',
    subtitle: 'Compose Multiplatform · Android APK + Linux .DEB / Windows .MSI',
    dsl: 'kotlin',
    files: [
      {
        path: 'settings.gradle.kts',
        language: 'kotlin',
        content: kmpSettingsGradle,
      },
      {
        path: 'gradle.properties',
        language: 'properties',
        content: kmpGradleProps,
      },
      {
        path: 'gradle/libs.versions.toml',
        language: 'text',
        content: kmpLibsVersions,
      },
      {
        path: 'build.gradle.kts',
        language: 'kotlin',
        content: kmpRootBuildGradle,
      },
      {
        path: 'composeApp/build.gradle.kts',
        language: 'kotlin',
        content: kmpComposeBuildGradle,
      },
      {
        path: 'composeApp/src/androidMain/AndroidManifest.xml',
        language: 'xml',
        content: kmpAndroidManifest,
      },
      {
        path: 'composeApp/src/androidMain/res/values/strings.xml',
        language: 'xml',
        content: kmpStringsXml,
      },
      {
        path: 'composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/model/GradleModels.kt',
        language: 'kotlin',
        content: kmpModelsKt,
      },
      {
        path: 'composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/templates/DefaultTemplates.kt',
        language: 'kotlin',
        content: kmpTemplatesKt,
      },
      {
        path: 'composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/engine/GradleEngine.kt',
        language: 'kotlin',
        content: kmpEngineKt,
      },
      {
        path: 'composeApp/src/commonMain/kotlin/com/gradlestudio/kmp/ui/GradleStudioApp.kt',
        language: 'kotlin',
        content: kmpAppUiKt,
      },
      {
        path: 'composeApp/src/androidMain/kotlin/com/gradlestudio/kmp/MainActivity.kt',
        language: 'kotlin',
        content: kmpMainActivityKt,
      },
      {
        path: 'composeApp/src/desktopMain/kotlin/com/gradlestudio/kmp/DesktopMain.kt',
        language: 'kotlin',
        content: kmpDesktopMainKt,
      },
      {
        path: 'composeApp/src/commonTest/kotlin/com/gradlestudio/kmp/GradleEngineTest.kt',
        language: 'kotlin',
        content: kmpTestKt,
      },
      {
        path: '.github/workflows/build-kotlin-multiplatform.yml',
        language: 'text',
        content: kmpCiWorkflow,
      },
    ],
  },
];
