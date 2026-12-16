export interface PackageMetadata {
    name: string;
    version: string;
    license: string;
    devDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    engines: Record<string, string>;
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    bundledDependencies?: string[];
    bundleDependencies?: string[];
    bin?: string | Record<string, string>;
}

export type VersionMetadata = Pick<PackageMetadata, 'name' | 'version'>;

export interface LockedPackage {
    name?: string;
    version?: string;
    resolved?: string;
    integrity?: string;
    link?: boolean;
    inBundle?: boolean;
    hasInstallScript?: boolean;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    engines?: Record<string, string>;
}

export interface PackageLock {
    name: string;
    version: string;
    lockfileVersion: number;
    packages: Record<string, LockedPackage> & { '': LockedPackage };
}

export interface ReleaseEvent {
    repository: { full_name: string; private: boolean };
    inputs: { version: string };
}

export type PublicationLock = Pick<PackageLock, 'version' | 'packages'>;
export type Fetcher = (url: string, options: RequestInit) => Promise<Response>;

export interface NpmPackResult {
    filename: string;
}
