export type SettingsValues = { [key:string]:string };

/**
 * Export settings remembered between runs as `key=value` lines. The file lives in the user's
 * Animate configuration folder, so each artist keeps their own settings across documents.
 */
export class SettingsFile {
    public static readonly FILE_NAME = 'animate-spine-converter-settings.txt';

    public static uri():string {
        return fl.configURI + SettingsFile.FILE_NAME;
    }

    public static parse(text:string):SettingsValues {
        const values:SettingsValues = {};
        const lines = text.split(/\r?\n/);

        for (let i = 0; i < lines.length; i++) {
            // No String.prototype.trim: Animate's script engine predates it.
            const separator = lines[i].indexOf('=');
            if (separator <= 0) continue;
            values[lines[i].substring(0, separator)] = lines[i].substring(separator + 1);
        }

        return values;
    }

    public static serialize(values:SettingsValues):string {
        const lines:string[] = [];

        for (const key in values) {
            if (Object.prototype.hasOwnProperty.call(values, key)) {
                lines.push(key + '=' + values[key]);
            }
        }

        return lines.join('\n') + '\n';
    }

    /** The saved settings, or none when nothing was saved yet. */
    public static load(uri:string):SettingsValues {
        if (!FLfile.exists(uri)) return {};
        return SettingsFile.parse(FLfile.read(uri));
    }

    public static save(uri:string, values:SettingsValues):boolean {
        return FLfile.write(uri, SettingsFile.serialize(values));
    }
}
