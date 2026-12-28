// Build logic shared by the provider modules: the unstyled.keycloak-provider
// convention plugin.
plugins {
    `kotlin-dsl`
}

repositories {
    mavenCentral()
}

dependencies {
    // com.vanniktech.maven.publish: the provider modules' Maven publications.
    implementation("com.vanniktech:gradle-maven-publish-plugin:0.37.0")
}
