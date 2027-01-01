/** The project check (core: verify/project.ts) on the files of a workspace. Kept apart from lib/syntax, which the first screen loads: this brings the parsers. */
import { checkProject, type ProjectCheck } from "@omniforge/core";
import { syntaxOf } from "./syntax";

export const checkFiles = (files: Record<string, string>, only?: string[]): Promise<ProjectCheck> => checkProject(files, { syntax: syntaxOf, only });
