/* FactoryFloorPhotos: runs the photo sync script and nothing else.
   It is its own app so that macOS gives the Photos permission to this app,
   not to every bash script. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>

int main(void) {
    const char *home = getenv("HOME");
    char script[1024];
    if (!home || snprintf(script, sizeof script, "%s/.local/share/factory-floor/sync-favourites.sh", home) >= (int)sizeof script) {
        fprintf(stderr, "FactoryFloorPhotos: HOME is not set\n");
        return 1;
    }
    execl("/bin/bash", "/bin/bash", script, (char *)NULL);
    fprintf(stderr, "FactoryFloorPhotos: cannot start %s: %s\n", script, strerror(errno));
    return 1;
}
