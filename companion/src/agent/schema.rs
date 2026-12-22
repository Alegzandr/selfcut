//! Definitions of the Companion tools, and the check of their arguments.
//!
//! The schema shown to the agent is the one its call is checked against, so the
//! two cannot disagree. Only the keywords used below are understood.

use std::sync::LazyLock;

use serde_json::{Map, Value, json};

use crate::error::{ApiError, Result};

/// Written by `npm run companion:schema` from `src/companion/commands/`.
const ENGINE_TOOLS: &str = include_str!("../../schema/engine-tools.json");

pub const INSTRUCTIONS: &str = include_str!("instructions.md");

const PROJECT_HELP: &str = "Project to work on: \"live\" for the one open in the user's browser, \
     or an id from list_projects, create_project or open_project. Default: the project you used \
     last, else the live one.";

pub struct Catalog {
    /// Everything the agent sees, in the order it sees it.
    pub tools: Vec<Value>,
    engine: Vec<EngineTool>,
}

pub struct EngineTool {
    pub name: String,
    pub read_only: bool,
}

pub static CATALOG: LazyLock<Catalog> = LazyLock::new(|| {
    let mut tools = companion_tools();
    let mut engine = Vec::new();
    for tool in engine_tools() {
        let Some(name) = tool["name"].as_str().map(str::to_owned) else { continue };
        let read_only = tool["annotations"]["readOnlyHint"].as_bool().unwrap_or(false);
        engine.push(EngineTool { name, read_only });
        tools.push(with_project(tool));
    }
    Catalog { tools, engine }
});

impl Catalog {
    pub fn engine_tool(&self, name: &str) -> Option<&EngineTool> {
        self.engine.iter().find(|tool| tool.name == name)
    }

    pub fn companion_tool(&self, name: &str) -> Option<&Value> {
        if self.engine_tool(name).is_some() {
            return None;
        }
        self.tools.iter().find(|tool| tool["name"] == name)
    }

    pub fn names(&self) -> Vec<&str> {
        self.tools.iter().filter_map(|tool| tool["name"].as_str()).collect()
    }
}

fn engine_tools() -> Vec<Value> {
    let parsed: Value = serde_json::from_str(ENGINE_TOOLS).unwrap_or_default();
    match parsed {
        Value::Array(tools) => tools,
        Value::Object(mut root) => match root.remove("tools") {
            Some(Value::Array(tools)) => tools,
            _ => Vec::new(),
        },
        _ => Vec::new(),
    }
}

/// The page knows one project, its own: choosing one is the Companion's job.
fn with_project(mut tool: Value) -> Value {
    if let Some(schema) = tool.get_mut("inputSchema").and_then(Value::as_object_mut) {
        let properties = schema.entry("properties").or_insert_with(|| json!({}));
        if let Some(properties) = properties.as_object_mut() {
            properties.insert("project".into(), project_property());
        }
    }
    // Unsaid, MCP assumes a tool reaches out to the world. These never do.
    if let Some(hints) = tool.get_mut("annotations").and_then(Value::as_object_mut) {
        hints.entry("openWorldHint").or_insert(json!(false));
    }
    tool
}

fn project_property() -> Value {
    json!({ "type": "string", "description": PROJECT_HELP })
}

/// What a tool does to the machine and to the project, as MCP hints.
enum Effect {
    /// Looks, changes nothing.
    Read,
    /// Adds something, or can be undone.
    Write,
    /// Same, and doing it twice is doing it once.
    Idempotent,
    /// Can lose something: replaces a file when told to, stops work under way.
    Destructive,
}

fn tool(name: &str, title: &str, effect: Effect, description: &str, mut schema: Value) -> Value {
    schema["type"] = json!("object");
    schema["additionalProperties"] = json!(false);
    if schema.get("properties").is_none() {
        schema["properties"] = json!({});
    }
    let read_only = matches!(effect, Effect::Read);
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "title": title,
            "readOnlyHint": read_only,
            "destructiveHint": matches!(effect, Effect::Destructive),
            "idempotentHint": read_only || matches!(effect, Effect::Idempotent),
            // Everything happens on this machine, in SelfCut and its files.
            "openWorldHint": false,
        },
    })
}

fn companion_tools() -> Vec<Value> {
    let path_help = "Absolute path, or one starting with ~/.";
    vec![
        tool(
            "companion_status",
            "Companion status",
            Effect::Read,
            "What SelfCut can do on this machine right now: tabs connected and what they allow, \
             projects open, whether projects can be edited without a tab (needs a Chromium-based \
             browser), ffmpeg and the native render formats, the default folders, and the folders \
             you may read and write in. Call it first.",
            json!({}),
        ),
        tool(
            "list_projects",
            "List projects",
            Effect::Read,
            "The project open in the user's browser, the ones you opened from disk, and the \
             .selfcut files in the projects folder. Gives the ids the `project` argument of every \
             other tool takes.",
            json!({}),
        ),
        tool(
            "create_project",
            "Create a project",
            Effect::Write,
            "Create an empty project, save it as a new .selfcut file and make it your current \
             project. It is not shown in the user's browser. Every later edit is saved to that \
             file on its own.",
            json!({
                "properties": {
                    "name": {
                        "type": "string",
                        "minLength": 1,
                        "maxLength": 200,
                        "description": "Name of the project.",
                    },
                    "aspect_ratio": {
                        "type": "string",
                        "enum": ["16:9", "9:16", "1:1", "4:5"],
                        "description": "Shape of the picture. 16:9 for YouTube, 9:16 for TikTok, Reels and Shorts. Default 16:9; it can be changed later.",
                    },
                    "path": {
                        "type": "string",
                        "description": format!("Where to save it, ending in .selfcut. {path_help} Default: a new file named after the project in the projects folder."),
                    },
                },
                "required": ["name"],
            }),
        ),
        tool(
            "open_project",
            "Open a project",
            Effect::Idempotent,
            "Open a .selfcut file and make it your current project. Its source files are looked \
             up where they were last seen and next to the project; the ones not found are listed \
             so you can call relink_media. Edits are saved back to the file on their own, after a \
             backup of the original.",
            json!({
                "properties": {
                    "path": { "type": "string", "description": format!("The .selfcut file. {path_help}") },
                },
                "required": ["path"],
            }),
        ),
        tool(
            "close_project",
            "Close a project",
            Effect::Idempotent,
            "Close a project opened from disk. Everything is already saved; its undo history is \
             dropped. The project open in the user's browser cannot be closed.",
            json!({ "properties": { "project": project_property() } }),
        ),
        tool(
            "save_project_as",
            "Save a copy of a project",
            Effect::Destructive,
            "Write a copy of a project to a .selfcut file. Works on the user's open project too. \
             The project you are working on does not change: call open_project on the copy to edit \
             that one instead. Ordinary saving needs no call, projects on disk save themselves.",
            json!({
                "properties": {
                    "path": {
                        "type": "string",
                        "description": format!("The new file, ending in .selfcut. {path_help}"),
                    },
                    "overwrite": {
                        "type": "boolean",
                        "description": "Replace the file if it exists. Default false. Only when the user asked for it.",
                    },
                    "project": project_property(),
                },
                "required": ["path"],
            }),
        ),
        tool(
            "list_media",
            "List media files",
            Effect::Read,
            "The video, audio, image, subtitle, .cube and .selfcut files of a folder, with size \
             and date. To know what is inside them, import them and use inspect_media.",
            json!({
                "properties": {
                    "directory": { "type": "string", "description": path_help },
                    "recursive": {
                        "type": "boolean",
                        "description": "Look in sub-folders too, four levels down at most. Default false.",
                    },
                },
                "required": ["directory"],
            }),
        ),
        tool(
            "import_media",
            "Import media",
            Effect::Write,
            "Add files from disk to a project's media library, and optionally to the end of the \
             timeline in the order given. A subtitle file becomes a caption track right away, a .cube \
             file a LUT for set_color. Files are read where they are, never copied or changed.",
            json!({
                "properties": {
                    "paths": {
                        "type": "array",
                        "items": { "type": "string", "minLength": 1 },
                        "minItems": 1,
                        "maxItems": 200,
                        "description": path_help,
                    },
                    "place": {
                        "type": "string",
                        "enum": ["none", "append"],
                        "description": "\"none\" (default) only fills the library; \"append\" also puts each file on the timeline, one after the other.",
                    },
                    "project": project_property(),
                },
                "required": ["paths"],
            }),
        ),
        tool(
            "relink_media",
            "Relink a missing file",
            Effect::Idempotent,
            "Point a media asset whose file was moved or renamed at the file on disk. Clips that \
             use it stay as they are.",
            json!({
                "properties": {
                    "asset_id": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The asset, from open_project's missing_media or from get_project.",
                    },
                    "path": {
                        "type": "string",
                        "description": format!("The file it should read. {path_help}"),
                    },
                    "project": project_property(),
                },
                "required": ["asset_id", "path"],
            }),
        ),
        tool(
            "render_project",
            "Render a project",
            Effect::Destructive,
            "Render a project to a video or audio file. It runs in the background as a job: the \
             call waits up to wait_seconds, then returns the job, finished or not; follow it with \
             get_job. Give `preset` for a file to publish, or `native_format` for a master through \
             ffmpeg (companion_status lists what this machine has). With neither, H.264 at \
             `resolution` in the project's shape. Look at a preview before you render.",
            json!({
                "properties": {
                    "preset": {
                        "type": "string",
                        "minLength": 1,
                        "description": "Export preset id, such as youtube-1080, tiktok-1080, square-1080, portrait45-1080 or mp3-192. It must fit the project's aspect ratio: list_options has the ones that do.",
                    },
                    "native_format": {
                        "type": "string",
                        "enum": ["prores422hq", "prores4444", "dnxhr_hq", "h264_hw", "hevc_hw"],
                        "description": "ProRes and DNxHR give an editing master (.mov); the _hw ones use the graphics card (.mp4).",
                    },
                    "resolution": {
                        "type": "string",
                        "enum": ["720", "1080", "1440", "4k"],
                        "description": "For native_format, or when neither preset nor native_format is given. Default 1080.",
                    },
                    "range": {
                        "type": "object",
                        "properties": {
                            "start_ms": { "type": "number", "minimum": 0 },
                            "end_ms": { "type": "number", "minimum": 0 },
                        },
                        "required": ["start_ms", "end_ms"],
                        "additionalProperties": false,
                        "description": "Render only this part of the timeline.",
                    },
                    "normalize": {
                        "type": "boolean",
                        "description": "Bring the sound to the loudness platforms expect. Default: true for presets, false for native formats.",
                    },
                    "path": {
                        "type": "string",
                        "description": format!("File to write. {path_help} Default: a new file in the renders folder."),
                    },
                    "overwrite": {
                        "type": "boolean",
                        "description": "Replace `path` if it exists. Default false. Only when the user asked for it.",
                    },
                    "wait_seconds": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 50,
                        "description": "How long to wait for the end before returning the running job. Default 25.",
                    },
                    "project": project_property(),
                },
            }),
        ),
        tool(
            "get_job",
            "Follow a render",
            Effect::Read,
            "State, progress and result of a render job. With wait_seconds it answers as soon as \
             the job ends, which beats asking again and again.",
            json!({
                "properties": {
                    "job_id": { "type": "string", "minLength": 1 },
                    "wait_seconds": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 50,
                        "description": "Default 0: answer now.",
                    },
                },
                "required": ["job_id"],
            }),
        ),
        tool(
            "cancel_job",
            "Cancel a render",
            Effect::Destructive,
            "Stop a render job and drop what it had written. A finished file is left alone.",
            json!({
                "properties": { "job_id": { "type": "string", "minLength": 1 } },
                "required": ["job_id"],
            }),
        ),
        tool(
            "list_jobs",
            "List renders",
            Effect::Read,
            "Render jobs since the Companion started, latest first.",
            json!({}),
        ),
    ]
}

/// Arguments checked against the tool's schema. Every problem is reported at
/// once, so an agent fixes its call in one go.
pub fn validate(tool: &Value, arguments: Value) -> Result<Map<String, Value>> {
    let name = tool["name"].as_str().unwrap_or_default();
    let mut arguments = match arguments {
        Value::Null => Map::new(),
        Value::Object(map) => map,
        _ => {
            return Err(ApiError::new(
                "invalid_arguments",
                format!("The arguments of {name} must be an object."),
            ));
        }
    };
    // Several clients fill every optional argument they do not use with null.
    let required = tool["inputSchema"]["required"].as_array().cloned().unwrap_or_default();
    arguments.retain(|key, value| !value.is_null() || required.iter().any(|name| name == key));
    let mut problems = Vec::new();
    check_object(&tool["inputSchema"], &arguments, "", &mut problems);
    if problems.is_empty() {
        return Ok(arguments);
    }
    Err(ApiError::new(
        "invalid_arguments",
        format!("Invalid arguments for {name}: {}", problems.join(" ")),
    ))
}

fn check(schema: &Value, value: &Value, at: &str, problems: &mut Vec<String>) {
    let expected = schema["type"].as_str().unwrap_or_default();
    let fits = match expected {
        "object" => value.is_object(),
        "array" => value.is_array(),
        "string" => value.is_string(),
        "boolean" => value.is_boolean(),
        "integer" => value.as_f64().is_some_and(|n| n.fract() == 0.0),
        "number" => value.is_number(),
        _ => true,
    };
    if !fits {
        let article = if matches!(expected, "object" | "array" | "integer") { "an" } else { "a" };
        problems.push(format!("`{at}` must be {article} {expected}."));
        return;
    }
    if let Some(allowed) = schema["enum"].as_array()
        && !allowed.contains(value)
    {
        let allowed: Vec<_> = allowed.iter().map(Value::to_string).collect();
        problems.push(format!("`{at}` must be one of {}.", allowed.join(", ")));
    }
    if let Some(n) = value.as_f64() {
        if schema["minimum"].as_f64().is_some_and(|min| n < min) {
            problems.push(format!("`{at}` must be at least {}.", schema["minimum"]));
        }
        if schema["maximum"].as_f64().is_some_and(|max| n > max) {
            problems.push(format!("`{at}` must be at most {}.", schema["maximum"]));
        }
    }
    if let Some(text) = value.as_str() {
        let length = text.chars().count() as u64;
        if schema["minLength"].as_u64().is_some_and(|min| length < min) {
            problems.push(format!("`{at}` must not be empty."));
        }
        if let Some(max) = schema["maxLength"].as_u64().filter(|max| length > *max) {
            problems.push(format!("`{at}` must be at most {max} characters."));
        }
    }
    if let Some(items) = value.as_array() {
        let count = items.len() as u64;
        if schema["minItems"].as_u64().is_some_and(|min| count < min) {
            problems.push(format!("`{at}` must not be empty."));
        }
        if let Some(max) = schema["maxItems"].as_u64().filter(|max| count > *max) {
            problems.push(format!("`{at}` takes at most {max} entries, split the call."));
        }
        for (i, item) in items.iter().enumerate() {
            check(&schema["items"], item, &format!("{at}[{i}]"), problems);
        }
    }
    if let Some(map) = value.as_object() {
        check_object(schema, map, at, problems);
    }
}

fn check_object(schema: &Value, map: &Map<String, Value>, at: &str, problems: &mut Vec<String>) {
    let empty = Map::new();
    let properties = schema["properties"].as_object().unwrap_or(&empty);
    let path = |key: &str| if at.is_empty() { key.to_owned() } else { format!("{at}.{key}") };
    for key in schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        if !map.contains_key(key) {
            problems.push(format!("`{}` is required.", path(key)));
        }
    }
    for (key, value) in map {
        if let Some(schema) = properties.get(key) {
            check(schema, value, &path(key), problems);
            continue;
        }
        let known: Vec<_> = properties.keys().map(|k| format!("`{k}`")).collect();
        let takes = if known.is_empty() { "nothing".to_owned() } else { known.join(", ") };
        problems.push(format!("`{}` is not an argument, it takes {takes}.", path(key)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool_named(name: &str) -> &'static Value {
        CATALOG.companion_tool(name).expect(name)
    }

    fn message(name: &str, arguments: Value) -> String {
        validate(tool_named(name), arguments).unwrap_err().message
    }

    #[test]
    fn every_tool_is_well_formed_and_named_once() {
        let mut names = CATALOG.names();
        let count = names.len();
        names.sort_unstable();
        names.dedup();
        assert_eq!(names.len(), count, "two tools share a name");
        for tool in &CATALOG.tools {
            let name = tool["name"].as_str().unwrap();
            assert!(name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'), "{name}");
            assert!(tool["description"].as_str().is_some_and(|d| d.len() > 20), "{name}");
            assert_eq!(tool["inputSchema"]["type"], "object", "{name}");
            assert!(tool["annotations"]["readOnlyHint"].is_boolean(), "{name}");
        }
    }

    /// An empty list would mean the schema was never generated, and an agent
    /// that can open a project without being able to touch it.
    #[test]
    fn engine_tools_are_embedded_and_take_a_project() {
        assert!(!CATALOG.engine.is_empty());
        for engine in &CATALOG.engine {
            let tool = CATALOG.tools.iter().find(|tool| tool["name"] == engine.name).unwrap();
            assert_eq!(tool["inputSchema"]["properties"]["project"]["type"], "string");
        }
    }

    #[test]
    fn problems_say_how_to_fix_the_call_and_come_together() {
        let text = message("create_project", json!({ "title": "x", "aspect_ratio": "4:3" }));
        assert!(text.contains("`name` is required."), "{text}");
        assert!(text.contains("`title` is not an argument, it takes"), "{text}");
        assert!(text.contains(r#"`aspect_ratio` must be one of "16:9""#), "{text}");

        let text = message("import_media", json!({ "paths": ["/a", 3] }));
        assert!(text.contains("`paths[1]` must be a string."), "{text}");
        let text = message("import_media", json!({ "paths": "/a" }));
        assert!(text.contains("`paths` must be an array."), "{text}");
        let text =
            message("render_project", json!({ "range": { "start_ms": -1 }, "wait_seconds": 900 }));
        assert!(text.contains("`range.start_ms` must be at least 0."), "{text}");
        assert!(text.contains("`range.end_ms` is required."), "{text}");
        assert!(text.contains("`wait_seconds` must be at most 50."), "{text}");
        assert!(message("list_jobs", json!([])).contains("must be an object"));
    }

    #[test]
    fn null_means_absent_unless_the_argument_is_required() {
        let ok = validate(
            tool_named("create_project"),
            json!({ "name": "A", "path": null, "aspect_ratio": null }),
        );
        assert_eq!(ok.unwrap().len(), 1);
        let text = message("create_project", json!({ "name": null }));
        assert!(text.contains("`name` must be a string."), "{text}");
        assert!(validate(tool_named("list_jobs"), Value::Null).is_ok());
    }
}
