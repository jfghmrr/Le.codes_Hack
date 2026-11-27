use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BinaryHeap, HashMap},
    time::{Duration, Instant},
};

const STEP: f64 = 0.1;
const TURN: f64 = 15.0;
const TURN_COST: f64 = 0.12;
const CLEARANCE: f64 = 0.025;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Pose {
    pub x: f64,
    pub z: f64,
    pub yaw_deg: f64,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub pose: Pose,
    pub width_m: f64,
    pub depth_m: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanRequest {
    schema_version: u8,
    room_width_m: f64,
    room_depth_m: f64,
    object_id: String,
    object: Rect,
    goal: Pose,
    obstacles: Vec<Rect>,
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
enum Status {
    Found,
    InvalidGoal,
    InsufficientData,
    SearchBudgetExhausted,
    NoPathInModel,
}

#[derive(Serialize)]
pub struct Step {
    object_id: String,
    waypoints: Vec<Pose>,
}

#[derive(Serialize)]
pub struct PlanResult {
    status: Status,
    ordered_steps: Vec<Step>,
    expanded: usize,
}

type Point = (f64, f64);
type State = (i32, i32, i32);

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Placement {
    object_id: String,
    rect: Rect,
    goal: Option<Pose>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SequenceRequest {
    schema_version: u8,
    room_width_m: f64,
    room_depth_m: f64,
    objects: Vec<Placement>,
}

impl SequenceRequest {
    fn single(&self, room: &[Placement], index: usize) -> PlanRequest {
        let object = &room[index];
        PlanRequest {
            schema_version: self.schema_version,
            room_width_m: self.room_width_m,
            room_depth_m: self.room_depth_m,
            object_id: object.object_id.clone(),
            object: object.rect,
            goal: object.goal.unwrap_or(object.rect.pose),
            obstacles: room
                .iter()
                .enumerate()
                .filter_map(|(i, o)| (i != index).then_some(o.rect))
                .collect(),
        }
    }
}

/// Ищет порядок перемещений непосредственно в целевые позиции.
pub fn plan_sequence(request: SequenceRequest) -> PlanResult {
    let failure = |status| PlanResult {
        status,
        ordered_steps: vec![],
        expanded: 0,
    };
    let moves: Vec<_> = request
        .objects
        .iter()
        .enumerate()
        .filter_map(|(i, o)| o.goal.map(|_| i))
        .collect();
    if !(1..=4).contains(&moves.len())
        || request.objects.len() > 12
        || request.objects.iter().enumerate().any(|(i, o)| {
            request.objects[..i]
                .iter()
                .any(|p| p.object_id == o.object_id)
        })
    {
        return failure(Status::InsufficientData);
    }
    let mut target = request.objects.clone();
    for object in &mut target {
        if let Some(goal) = object.goal {
            object.rect.pose = goal;
        }
    }
    for index in 0..request.objects.len() {
        let start = request.single(&request.objects, index);
        if !start.adequate() || !start.fits(start.object.pose, CLEARANCE) {
            return failure(Status::InsufficientData);
        }
        let end = request.single(&target, index);
        if !end.fits(end.goal, CLEARANCE) {
            return failure(Status::InvalidGoal);
        }
    }
    let mut search = SequenceSearch {
        until: Instant::now() + Duration::from_secs(2),
        exhausted: false,
        expanded: 0,
    };
    let steps = search.visit(&request, &request.objects, &moves);
    let status = if steps.is_some() {
        Status::Found
    } else if search.exhausted {
        Status::SearchBudgetExhausted
    } else {
        Status::NoPathInModel
    };
    PlanResult {
        status,
        ordered_steps: steps.unwrap_or_default(),
        expanded: search.expanded,
    }
}

struct SequenceSearch {
    until: Instant,
    exhausted: bool,
    expanded: usize,
}

impl SequenceSearch {
    fn visit(
        &mut self,
        request: &SequenceRequest,
        room: &[Placement],
        remaining: &[usize],
    ) -> Option<Vec<Step>> {
        if remaining.is_empty() {
            return Some(vec![]);
        }
        for &index in remaining {
            if Instant::now() >= self.until {
                self.exhausted = true;
                return None;
            }
            let step = request.single(room, index);
            let goal = step.goal;
            let result = plan(step);
            self.expanded += result.expanded;
            if result.status == Status::SearchBudgetExhausted {
                self.exhausted = true;
            }
            if result.status != Status::Found {
                continue;
            }
            let mut next = room.to_vec();
            next[index].rect.pose = goal;
            let rest: Vec<_> = remaining.iter().copied().filter(|&i| i != index).collect();
            if let Some(tail) = self.visit(request, &next, &rest) {
                let mut steps = result.ordered_steps;
                steps.extend(tail);
                return Some(steps);
            }
        }
        None
    }
}

fn axes(pose: Pose) -> [Point; 2] {
    let (s, c) = pose.yaw_deg.to_radians().sin_cos();
    [(c, -s), (s, c)]
}

fn dot(a: Point, b: Point) -> f64 {
    a.0 * b.0 + a.1 * b.1
}

fn reach(rect: Rect, basis: [Point; 2], axis: Point) -> f64 {
    (dot(basis[0], axis).abs() * rect.width_m + dot(basis[1], axis).abs() * rect.depth_m) / 2.0
}

fn angular_difference(a: f64, b: f64) -> f64 {
    (b - a + 180.0).rem_euclid(360.0) - 180.0
}

impl PlanRequest {
    fn adequate(&self) -> bool {
        let valid_pose =
            |p: Pose| p.x.is_finite() && p.z.is_finite() && (0.0..360.0).contains(&p.yaw_deg);
        let valid_rect = |r: Rect| {
            valid_pose(r.pose)
                && (0.05..=12.0).contains(&r.width_m)
                && (0.05..=12.0).contains(&r.depth_m)
        };
        self.schema_version == 1
            && (0.5..=16.0).contains(&self.room_width_m)
            && (0.5..=16.0).contains(&self.room_depth_m)
            && !self.object_id.is_empty()
            && self.object_id.len() <= 64
            && self.obstacles.len() <= 30
            && self.obstacles.iter().copied().all(valid_rect)
            && valid_rect(self.object)
            && valid_pose(self.goal)
    }

    fn fits(&self, pose: Pose, pad: f64) -> bool {
        let rect = Rect {
            pose,
            ..self.object
        };
        let a = axes(pose);
        let rx = reach(rect, a, (1.0, 0.0));
        let rz = reach(rect, a, (0.0, 1.0));
        if pose.x - rx < pad
            || pose.z - rz < pad
            || pose.x + rx > self.room_width_m - pad
            || pose.z + rz > self.room_depth_m - pad
        {
            return false;
        }
        self.obstacles.iter().all(|&other| {
            let b = axes(other.pose);
            let delta = (other.pose.x - pose.x, other.pose.z - pose.z);
            // Проекции на мировые оси дают дешёвый broad phase.
            [(1.0, 0.0), (0.0, 1.0)]
                .into_iter()
                .chain(a)
                .chain(b)
                .any(|axis| {
                    dot(delta, axis).abs() >= reach(rect, a, axis) + reach(other, b, axis) + pad
                })
        })
    }

    fn edge(&self, from: Pose, to: Pose) -> bool {
        let angle = angular_difference(from.yaw_deg, to.yaw_deg);
        let radius = self.object.width_m.hypot(self.object.depth_m) / 2.0;
        let travel = (to.x - from.x).hypot(to.z - from.z) + radius * angle.to_radians().abs();
        let steps = (travel / 0.035).ceil().max(1.0) as usize;
        // Между проверками любая точка основания проходит не более половины этого запаса.
        let margin = CLEARANCE + travel / (2.0 * steps as f64);
        (0..=steps).all(|i| {
            let t = i as f64 / steps as f64;
            self.fits(
                Pose {
                    x: from.x + (to.x - from.x) * t,
                    z: from.z + (to.z - from.z) * t,
                    yaw_deg: (from.yaw_deg + angle * t).rem_euclid(360.0),
                },
                margin,
            )
        })
    }
}

pub fn plan(request: PlanRequest) -> PlanResult {
    let result = |status, expanded| PlanResult {
        status,
        ordered_steps: vec![],
        expanded,
    };
    let start = request.object.pose;
    let goal = request.goal;
    if !request.adequate() || !request.fits(start, CLEARANCE) {
        return result(Status::InsufficientData, 0);
    }
    if !request.fits(goal, CLEARANCE) {
        return result(Status::InvalidGoal, 0);
    }
    let found = |waypoints, expanded| PlanResult {
        status: Status::Found,
        expanded,
        ordered_steps: vec![Step {
            object_id: request.object_id.clone(),
            waypoints,
        }],
    };
    if request.edge(start, goal) {
        return found(vec![start, goal], 0);
    }
    let pose = |(x, z, yaw): State| Pose {
        x: start.x + x as f64 * STEP,
        z: start.z + z as f64 * STEP,
        yaw_deg: (start.yaw_deg + yaw as f64 * TURN).rem_euclid(360.0),
    };
    let estimate = |p: Pose| {
        (goal.x - p.x).hypot(goal.z - p.z)
            + TURN_COST * angular_difference(p.yaw_deg, goal.yaw_deg).abs() / TURN
    };
    let origin = (0, 0, 0);
    let mut queue = BinaryHeap::from([Reverse((0_i64, 0_i64, origin))]);
    let mut best = HashMap::from([(origin, (0_i64, origin))]);
    let deadline = Instant::now() + Duration::from_millis(500);
    let mut expanded = 0;
    while let Some(Reverse((_, cost, state))) = queue.pop() {
        if cost != best[&state].0 {
            continue;
        }
        if expanded >= 22_000 || Instant::now() >= deadline {
            return result(Status::SearchBudgetExhausted, expanded);
        }
        expanded += 1;
        let current = pose(state);
        if (goal.x - current.x).hypot(goal.z - current.z) <= STEP * 1.5
            && angular_difference(current.yaw_deg, goal.yaw_deg).abs() <= TURN
            && request.edge(current, goal)
        {
            let mut path = vec![goal, current];
            let mut parent = state;
            while parent != origin {
                parent = best[&parent].1;
                path.push(pose(parent));
            }
            path.reverse();
            return found(path, expanded);
        }
        for (dx, dz, da) in [
            (1, 0, 0),
            (-1, 0, 0),
            (0, 1, 0),
            (0, -1, 0),
            (0, 0, 1),
            (0, 0, -1),
        ] {
            let next = (state.0 + dx, state.1 + dz, (state.2 + da).rem_euclid(24));
            let new_cost = cost + if da == 0 { 100 } else { 120 };
            if best.get(&next).is_some_and(|&(known, _)| known <= new_cost) {
                continue;
            }
            let p = pose(next);
            if !request.edge(current, p) {
                continue;
            }
            best.insert(next, (new_cost, state));
            queue.push(Reverse((
                new_cost + (estimate(p) * 1000.0) as i64,
                new_cost,
                next,
            )));
        }
    }
    result(Status::NoPathInModel, expanded)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sequence_moves_blocker_first() {
        let input: SequenceRequest = serde_json::from_value(serde_json::json!({
            "schema_version": 1, "room_width_m": 5.0, "room_depth_m": 0.9,
            "objects": [
                {"object_id":"first","rect":{"pose":{"x":1.0,"z":0.45,"yaw_deg":0},"width_m":0.6,"depth_m":0.6},
                 "goal":{"x":2.0,"z":0.45,"yaw_deg":0}},
                {"object_id":"blocker","rect":{"pose":{"x":2.0,"z":0.45,"yaw_deg":0},"width_m":0.6,"depth_m":0.6},
                 "goal":{"x":3.5,"z":0.45,"yaw_deg":0}}
            ]
        })).unwrap();
        let result = plan_sequence(input);
        assert_eq!(result.status, Status::Found);
        assert_eq!(result.ordered_steps[0].object_id, "blocker");
        assert_eq!(result.ordered_steps[1].object_id, "first");
    }
    fn request() -> PlanRequest {
        PlanRequest {
            schema_version: 1,
            room_width_m: 5.0,
            room_depth_m: 4.0,
            object_id: "chair".into(),
            object: Rect {
                pose: Pose {
                    x: 1.0,
                    z: 2.0,
                    yaw_deg: 0.0,
                },
                width_m: 0.6,
                depth_m: 0.6,
            },
            goal: Pose {
                x: 4.0,
                z: 2.0,
                yaw_deg: 0.0,
            },
            obstacles: vec![],
        }
    }
    #[test]
    fn direct_route() {
        assert_eq!(plan(request()).ordered_steps[0].waypoints.len(), 2);
    }
    #[test]
    fn invalid_goal() {
        let mut input = request();
        input.goal.x = 4.9;
        assert_eq!(plan(input).status, Status::InvalidGoal);
    }
    #[test]
    fn detour_checked_along_each_edge() {
        let mut input = request();
        input.obstacles.push(Rect {
            pose: Pose {
                x: 2.5,
                z: 2.0,
                yaw_deg: 0.0,
            },
            width_m: 0.65,
            depth_m: 1.12,
        });
        assert!(!input.edge(input.object.pose, input.goal));
        let verification = PlanRequest {
            obstacles: input.obstacles.clone(),
            ..request()
        };
        let actual = plan(input);
        assert_eq!(actual.status, Status::Found);
        let points = &actual.ordered_steps[0].waypoints;
        assert!(points.len() > 2);
        assert!(
            points
                .windows(2)
                .all(|pair| verification.edge(pair[0], pair[1]))
        );
    }
    #[test]
    fn rotation_hits_wall_between_valid_ends() {
        let mut input = request();
        input.object.width_m = 1.4;
        input.object.depth_m = 1.0;
        let start = Pose {
            x: 0.78,
            z: 2.0,
            yaw_deg: 0.0,
        };
        let goal = Pose {
            yaw_deg: 90.0,
            ..start
        };
        assert!(input.fits(start, CLEARANCE) && input.fits(goal, CLEARANCE));
        assert!(!input.edge(start, goal));
    }
}
