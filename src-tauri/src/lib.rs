mod backup;
mod classes;
mod curriculum;
mod db;
mod gcal;
mod gradebook;
mod holidays;
mod massar;
mod progression;
mod projector;
mod resources;
mod seating;
mod shortcuts;
mod student_insights;

use tauri::{Manager, RunEvent, WindowEvent};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::GlobalShortcutExt;

fn cleanup_on_exit(app_handle: &tauri::AppHandle) {
    if let Some(proj) = app_handle.get_webview_window("projector") {
        let _ = proj.close();
    }
    #[cfg(desktop)]
    {
        let _ = app_handle.global_shortcut().unregister_all();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init());

    #[cfg(desktop)]
    let builder = builder.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, shortcut, event| {
                shortcuts::handle_shortcut_event(app, shortcut, event.state());
            })
            .build(),
    );

    let app_result = builder
        .setup(|app| {
            let db_state = db::init_db(app.handle())?;
            let shortcut_state = shortcuts::init_shortcuts(app.handle(), &db_state);
            app.manage(projector::ProjectorStateStore::default());
            app.manage(gcal::GcalSyncState::default());
            app.manage(shortcut_state);
            app.manage(db_state);
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                )
            {
                cleanup_on_exit(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            db::get_setting,
            db::set_setting,
            db::get_all_settings,
            db::delete_setting,
            db::get_db_status,
            curriculum::list_textbooks,
            curriculum::get_textbook_curriculum,
            classes::list_classes,
            classes::create_class,
            classes::update_class,
            classes::delete_class,
            classes::list_students,
            classes::add_student,
            classes::bulk_add_students,
            classes::rename_student,
            classes::delete_student,
            classes::reorder_students,
            classes::list_absent_student_ids,
            holidays::list_holidays,
            holidays::create_holiday,
            holidays::update_holiday,
            holidays::delete_holiday,
            progression::get_dashboard_queue,
            progression::get_class_curriculum_tree,
            progression::log_session,
            progression::delete_session_log,
            progression::jump_to_lesson,
            progression::reset_class_progression,
            projector::list_monitors,
            projector::is_projector_open,
            projector::open_projector_window,
            projector::close_projector_window,
            projector::push_projector_state,
            projector::get_projector_state,
            shortcuts::get_shortcuts_status,
            shortcuts::update_shortcuts_config,
            shortcuts::reset_shortcuts_config,
            seating::update_class_layout,
            seating::assign_or_swap_seat,
            seating::unseat_student,
            seating::auto_seat_students,
            seating::get_seating_session,
            seating::upsert_student_session_event,
            seating::update_student_task_flag,
            gradebook::get_gradebook,
            gradebook::create_grade_column,
            gradebook::update_grade_column,
            gradebook::reorder_grade_columns,
            gradebook::delete_grade_column,
            gradebook::upsert_grade,
            gradebook::export_gradebook_csv,
            resources::list_lesson_resources,
            resources::add_lesson_resource,
            resources::relink_lesson_resource,
            resources::delete_lesson_resource,
            resources::open_local_resource,
            backup::get_db_file_info,
            backup::backup_database,
            backup::restore_database,
            gcal::gcal_get_status,
            gcal::gcal_save_config,
            gcal::gcal_connect,
            gcal::gcal_disconnect,
            gcal::gcal_sync_now,
            gcal::gcal_clear_calendar,
            student_insights::get_extra_rubric_settings,
            student_insights::save_extra_rubric_settings,
            student_insights::get_class_extra_matrix,
            student_insights::upsert_student_extra_scores,
            student_insights::sync_extra_to_gradebook,
            student_insights::link_extra_grade_column,
            student_insights::get_student_profile,
            student_insights::delete_student_session_event,
            student_insights::export_extra_matrix_csv,
            massar::import_massar_template,
            massar::get_massar_template_info,
            massar::delete_massar_template,
            massar::save_massar_column_mappings,
            massar::save_student_massar_links,
            massar::export_massar_xlsx,
        ])
        .build(tauri::generate_context!());

    match app_result {
        Ok(app) => {
            app.run(|app_handle, event| {
                if let RunEvent::Exit = event {
                    cleanup_on_exit(app_handle);
                }
            });
        }
        Err(err) => {
            eprintln!("Failed to initialize Classroom Assistant: {err}");
        }
    }
}
